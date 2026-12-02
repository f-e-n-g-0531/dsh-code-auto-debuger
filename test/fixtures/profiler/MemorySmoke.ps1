param([switch]$AllowOwnedFixture, [string]$Helper = "./dist/profiler/win-x64/dsh-profiler.exe")
$ErrorActionPreference = "Stop"
if (!$AllowOwnedFixture) { throw "Use -AllowOwnedFixture to record ETW against a new test-owned process." }
$helperExe = (Resolve-Path -LiteralPath $Helper).Path
$scratch = [IO.Directory]::CreateTempSubdirectory("dsh-memory-smoke-").FullName
$fixture = $null
try {
    $program = @'
$ErrorActionPreference = "Stop"
[IO.File]::WriteAllText((Join-Path (Get-Location) "ready"), "ready")
while (!(Test-Path -LiteralPath "allocate")) { Start-Sleep -Milliseconds 50 }
$buffer = [byte[]]::new(96MB)
for ($i = 0; $i -lt $buffer.Length; $i += 4096) { $buffer[$i] = 1 }
Start-Sleep -Seconds 12
[GC]::KeepAlive($buffer)
'@
    $inputScript = Join-Path $scratch "fixture.ps1"
    [IO.File]::WriteAllText($inputScript, $program)
    $info = [Diagnostics.ProcessStartInfo]::new((Get-Process -Id $PID).Path)
    $info.WorkingDirectory = $scratch
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    foreach ($arg in @("-NoProfile", "-NonInteractive", "-File", $inputScript)) { $info.ArgumentList.Add($arg) }
    $fixture = [Diagnostics.Process]::Start($info)
    $null = $fixture.SafeHandle
    $ready = Join-Path $scratch "ready"
    $clock = [Diagnostics.Stopwatch]::StartNew()
    while (!(Test-Path -LiteralPath $ready)) {
        if ($fixture.HasExited -or $clock.ElapsedMilliseconds -gt 10000) { throw "Fixture did not start" }
        Start-Sleep -Milliseconds 50
    }
    $output = Join-Path $scratch "capture.etl"
    $trigger = Join-Path $scratch "allocate"
    $timer = Start-ThreadJob -ArgumentList $trigger -ScriptBlock { param($name) Start-Sleep -Seconds 3; [IO.File]::WriteAllText($name, "go") }
    try {
        $result = & $helperExe record $fixture.Id 8 $output $fixture.StartTime.ToUniversalTime().Ticks
        if ($LASTEXITCODE -ne 0) { throw "Performance helper failed" }
    } finally {
        Stop-Job -Job $timer -ErrorAction SilentlyContinue
        Remove-Job -Job $timer -ErrorAction SilentlyContinue
    }
    $report = $result | ConvertFrom-Json
    $samples = @($report.memory.samples)
    if ($report.pid -ne $fixture.Id -or $report.startTicks -ne $fixture.StartTime.ToUniversalTime().Ticks.ToString()) { throw "Wrong process identity" }
    if ($samples.Count -lt 8 -or $report.memory.durationMs -ne 8000 -or $samples.Count + $report.memory.missedSamples -ne 32) { throw "Incomplete memory recording" }
    $privateDelta = $samples[-1].privateBytes - $samples[0].privateBytes
    $workingDelta = $samples[-1].workingSetBytes - $samples[0].workingSetBytes
    if ($privateDelta -lt 64MB -or $workingDelta -lt 64MB) { throw "Expected committed and resident memory growth not observed" }
    $trace = (& $helperExe inspect $output) | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or @($trace.processes | Where-Object pid -eq $fixture.Id).Count -ne 1) { throw "ETL did not identify fixture uniquely" }
    "PASS: $($samples.Count) samples, private delta $privateDelta bytes, working-set delta $workingDelta bytes; target PID and ETL verified"
} finally {
    if ($fixture) {
        try {
            if (!$fixture.HasExited) { $fixture.Kill(); if (!$fixture.WaitForExit(10000)) { throw "Fixture cleanup timed out" } }
        } finally { $fixture.Dispose() }
    }
    if ([IO.Path]::GetDirectoryName($scratch) -eq [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetTempPath()) -and [IO.Path]::GetFileName($scratch).StartsWith("dsh-memory-smoke-")) {
        [IO.Directory]::Delete($scratch, $true)
    } else { throw "Unexpected scratch path" }
}
