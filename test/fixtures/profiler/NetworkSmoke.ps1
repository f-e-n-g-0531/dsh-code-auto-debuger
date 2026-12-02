param([switch]$AllowOwnedFixture, [string]$Helper = "./dist/profiler/win-x64/dsh-profiler.exe", [string]$Dotnet, [switch]$VerifyDisabled, [switch]$Fixture)
$ErrorActionPreference = "Stop"
if ($Fixture) {
    $flows = foreach ($ip in @([Net.IPAddress]::Loopback, [Net.IPAddress]::IPv6Loopback)) {
        $listener = [Net.Sockets.TcpListener]::new($ip, 0)
        $listener.Start()
        $tcp = [Net.Sockets.TcpClient]::new($ip.AddressFamily)
        $receiver = [Net.Sockets.UdpClient]::new([Net.IPEndPoint]::new($ip, 0))
        $sender = [Net.Sockets.UdpClient]::new([Net.IPEndPoint]::new($ip, 0))
        [pscustomobject]@{ ip = $ip; listener = $listener; tcp = $tcp; receiver = $receiver; sender = $sender }
    }
    Set-Content -LiteralPath ready -Value ready
    while (!(Test-Path -LiteralPath go)) { Start-Sleep -Milliseconds 30 }
    $ports = foreach ($flow in $flows) {
        $target = $flow.listener.LocalEndpoint
        $flow.tcp.Connect($target.Address, $target.Port)
        $accepted = $flow.listener.AcceptTcpClient()
        $payload = [byte[]]::new(1024)
        $tcpDst = $accepted.Client.LocalEndPoint.Port
        $tcpSrc = $flow.tcp.Client.LocalEndPoint.Port
        $udpDst = $flow.receiver.Client.LocalEndPoint.Port
        $udpSrc = $flow.sender.Client.LocalEndPoint.Port
        $accepted.ReceiveTimeout = 3000
        $flow.receiver.Client.ReceiveTimeout = 3000
        $remote = [Net.IPEndPoint]::new($flow.ip, 0)
        for ($i = 0; $i -lt 12; ++$i) {
            $flow.tcp.GetStream().Write($payload, 0, $payload.Length)
            $accepted.GetStream().ReadExactly($payload, 0, $payload.Length)
            $null = $flow.sender.Send($payload, $payload.Length, $flow.receiver.Client.LocalEndPoint)
            if ($flow.receiver.Receive([ref]$remote).Length -ne $payload.Length) { throw "UDP loopback mismatch" }
        }
        [pscustomobject]@{ address = $flow.ip.ToString(); tcpDst = $tcpDst; tcpSrc = $tcpSrc; udpDst = $udpDst; udpSrc = $udpSrc }
        $accepted.Dispose(); $flow.tcp.Dispose(); $flow.listener.Stop(); $flow.receiver.Dispose(); $flow.sender.Dispose()
    }
    ConvertTo-Json -InputObject @($ports) -Compress | Set-Content -LiteralPath ports.json
    Start-Sleep -Seconds 15
    exit
}

if (!$AllowOwnedFixture) { throw "Use -AllowOwnedFixture to capture only against a new test-owned process, using loopback traffic." }
$helperPath = (Resolve-Path -LiteralPath $Helper).Path
$runner = $helperPath; $prefix = @()
if ($Dotnet) { $runner = (Resolve-Path -LiteralPath $Dotnet).Path; $prefix = @($helperPath) }
function Invoke-Helper {
    $result = & $runner @prefix @args
    if ($LASTEXITCODE -ne 0) { throw "Profiler helper failed: $($args[0])" }
    $result | ConvertFrom-Json
}
$scratch = [IO.Directory]::CreateTempSubdirectory("dsh-network-smoke-").FullName
$process = $null
try {
    $info = [Diagnostics.ProcessStartInfo]::new((Get-Process -Id $PID).Path)
    $info.WorkingDirectory = $scratch
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    foreach ($arg in @("-NoProfile", "-NonInteractive", "-File", $PSCommandPath, "-Fixture")) { $info.ArgumentList.Add($arg) }
    $process = [Diagnostics.Process]::Start($info)
    $null = $process.SafeHandle
    $clock = [Diagnostics.Stopwatch]::StartNew()
    while (!(Test-Path -LiteralPath (Join-Path $scratch ready))) {
        if ($process.HasExited -or $clock.ElapsedMilliseconds -gt 10000) { throw "Fixture did not start" }
        Start-Sleep -Milliseconds 30
    }
    $output = Join-Path $scratch capture.etl
    $timer = Start-ThreadJob -ArgumentList (Join-Path $scratch go) -ScriptBlock { param($path) Start-Sleep -Seconds 3; Set-Content -LiteralPath $path -Value go }
    try {
        if ($VerifyDisabled) {
            $capture = Invoke-Helper record $process.Id 8 $output $process.StartTime.ToUniversalTime().Ticks
        } else {
            $capture = Invoke-Helper record $process.Id 8 $output $process.StartTime.ToUniversalTime().Ticks network
        }
    } finally {
        Stop-Job -Job $timer -ErrorAction SilentlyContinue
        Remove-Job -Job $timer -ErrorAction SilentlyContinue
    }
    $trace = Invoke-Helper inspect $output
    $selected = @($trace.processes | Where-Object pid -EQ $process.Id)
    if ($capture.pid -ne $process.Id -or $selected.Count -ne 1) { throw "Fixture ETL process identity was not unique" }
    $end = $trace.durationMs.ToString("R", [Globalization.CultureInfo]::InvariantCulture)
    $report = Invoke-Helper network $output $selected[0].index 0 $end
    if ($VerifyDisabled) {
        if (!(Test-Path -LiteralPath (Join-Path $scratch ports.json)) -or $report.available -or
            $report.buckets.Count -ne 0 -or $report.sentBytes -ne 0 -or $report.receivedBytes -ne 0 -or !$report.warnings) {
            throw "Default capture should report unavailable network data despite loopback traffic"
        }
        "PASS: default capture records no network data; helper reports unavailable."
        return
    }
    if (!$report.available) { throw "Missing network data: $($report.warnings -join "; ")" }
    if ($trace.eventsLost -ne 0) { throw "Cannot verify directional byte counts with lost events" }
    $expected = Get-Content -LiteralPath (Join-Path $scratch ports.json) -Raw | ConvertFrom-Json
    foreach ($flow in $expected) {
        foreach ($protocol in @("TCP", "UDP")) {
            $sendPort = if ($protocol -eq "TCP") { $flow.tcpDst } else { $flow.udpDst }
            $recvPort = if ($protocol -eq "TCP") { $flow.tcpSrc } else { $flow.udpSrc }
            $sendPeer = $report.peers | Where-Object { $_.protocol -eq $protocol -and $_.address -eq $flow.address -and $_.port -eq $sendPort }
            $recvPeer = $report.peers | Where-Object { $_.protocol -eq $protocol -and $_.address -eq $flow.address -and $_.port -eq $recvPort }
            if ($sendPeer.sentBytes -lt 12KB -or $recvPeer.receivedBytes -lt 12KB) {
                throw "Missing directional $protocol bytes for $($flow.address): expected send port $sendPort, receive port $recvPort; got $($report.peers | ConvertTo-Json -Compress)"
            }
        }
    }
    if (($report.buckets | Measure-Object -Property sentBytes -Sum).Sum -ne $report.sentBytes -or
        ($report.buckets | Measure-Object -Property receivedBytes -Sum).Sum -ne $report.receivedBytes) { throw "Bucket totals differ" }
    "PASS: TCP/UDP IPv4 and IPv6 peer direction, $($report.sentBytes) bytes sent, $($report.receivedBytes) bytes received; bucket totals reconcile."
} finally {
    if ($process) {
        try { if (!$process.HasExited) { $process.Kill(); if (!$process.WaitForExit(10000)) { throw "Fixture cleanup timed out" } } }
        finally { $process.Dispose() }
    }
    if ([IO.Path]::GetDirectoryName($scratch) -eq [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetTempPath()) -and
        [IO.Path]::GetFileName($scratch).StartsWith("dsh-network-smoke-")) { [IO.Directory]::Delete($scratch, $true) }
    else { throw "Unexpected scratch path" }
}
