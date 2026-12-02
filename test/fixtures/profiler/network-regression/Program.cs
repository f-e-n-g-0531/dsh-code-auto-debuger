static void Verify(bool value, string name)
{
    if (!value) throw new InvalidOperationException(name);
}

Verify(NetworkAnalysis.Classify(10) == (true, false) && NetworkAnalysis.Classify(11) == (false, false) &&
    NetworkAnalysis.Classify(26) == (true, true) && NetworkAnalysis.Classify(27) == (false, true), "send/receive opcode mapping");
foreach (int excluded in new[] { 12, 13, 14, 17, 18, 22, 29, 30, 34 })
    Verify(NetworkAnalysis.Classify(excluded) is null, $"excluded opcode {excluded}");

var totals = new NetworkAnalysis.Totals(index: 7, processStart: 200, processEnd: 2400, start: 250, end: 2500);
totals.Add(7, 249, true, 99, "TCP", "127.0.0.1", 8); // before window
totals.Add(8, 250, true, 99, "TCP", "127.0.0.1", 8); // wrong process index
totals.Add(7, 250, true, 10, "TCP", "127.0.0.1", 8);
totals.Add(7, 2249, false, 20, "UDP", "::1", 9);
totals.Add(7, 2250, true, 30, "UDP", "::1", 9);
totals.Add(7, 2400, true, 99, "TCP", "127.0.0.1", 8); // stale process after exit
var result = totals.Finish(confirmed: true, incomplete: true, discarded: true);
Verify(result.available && result.sentBytes == 40 && result.receivedBytes == 20, "process index, lifetime and window scope");
Verify(result.buckets.SequenceEqual(new[]
{
    new NetworkAnalysis.Bucket(250, 1250, 10, 0),
    new NetworkAnalysis.Bucket(1250, 2250, 0, 20),
    new NetworkAnalysis.Bucket(2250, 2500, 30, 0),
}), "dense half-open buckets and short final bucket");
Verify(result.peers[0] == new NetworkAnalysis.Peer("UDP", "::1", 9, 30, 20), "peer combines send and receive");
Verify(result.warnings.Length == 3, "loss, discarded events and partial lifecycle disclose limitations");
Verify(!totals.Finish(false, false, false).available, "lack of lifecycle evidence disallows PID-only statistics");
Verify(!new NetworkAnalysis.Totals(7, 0, 100, 0, 100).Finish(true, false, false).available, "no events is unavailable");
var gap = new NetworkAnalysis.Totals(7, 0, 2500, 0, 2500);
gap.Add(7, 0, true, 1, "TCP", "::1", 0);
gap.Add(7, 2500, true, 99, "TCP", "::1", 0);
Verify(gap.Finish(true, false, false).buckets.Skip(1).All(b => b.sentBytes == 0), "empty bucket and exclusive end");

var bounded = new NetworkAnalysis.Totals(7, 0, 600_001, 0, 600_001);
for (int port = 0; port <= 16_384; ++port)
    bounded.Add(7, 10, true, port, "TCP", "127.0.0.1", port);
result = bounded.Finish(true, false, false);
Verify(result.buckets.Length <= 240 && result.buckets[^1].endMs == 600_001, "bounded bucket output");
Verify(result.peers.Length == 20 && result.peers[0].port == 16_383 && result.warnings.Length == 1, "bounded peer ranking with warning");
Verify(result.sentBytes == 16_384L * 16_385 / 2 && result.buckets.Sum(b => b.sentBytes) == result.sentBytes, "peer truncation preserves total coverage");
Console.WriteLine("PASS: network aggregate timing, process identity, retransmit exclusion, warnings and caps.");
