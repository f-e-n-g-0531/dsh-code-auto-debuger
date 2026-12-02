using System.Net;
using Microsoft.Diagnostics.Tracing;
using Microsoft.Diagnostics.Tracing.Etlx;
using Microsoft.Diagnostics.Tracing.Parsers.Kernel;

internal static class NetworkAnalysis
{
    internal static object Analyze(TraceLog log, TraceProcess process, double start, double end)
    {
        if (!double.IsFinite(start) || !double.IsFinite(end) || start < 0 || start >= end ||
            end > log.SessionDuration.TotalMilliseconds + 0.000001)
            throw new ArgumentException("分析区间必须在录制时间内。");

        int index = (int)process.ProcessIndex;
        // TraceLog can synthesize a row from a PID alone. Demand start/rundown evidence before
        // trusting the selected instance, even if the requested window starts later than its start event.
        bool confirmed = log.Events.Any(e => e is ProcessTraceData &&
            e.Opcode is (TraceEventOpcode.Start or TraceEventOpcode.DataCollectionStart) &&
            e.ProcessID == process.ProcessID && (int?)e.Process()?.ProcessIndex == index);
        var totals = new Totals(index, process.StartTimeRelativeMsec, process.EndTimeRelativeMsec, start, end);
        bool discarded = false;
        if (confirmed)
        {
            foreach (var e in log.Events.FilterByTime(start, end))
            {
                if (e is not (TcpIpSendTraceData or TcpIpTraceData or TcpIpV6SendTraceData or
                    TcpIpV6TraceData or UdpIpTraceData or UpdIpV6TraceData) || Classify((int)e.Opcode) is not { } direction) continue;
                if (e.ProcessID != process.ProcessID || e.Process() is not { } attributed ||
                    !totals.Matches((int)attributed.ProcessIndex, e.TimeStampRelativeMSec)) continue;
                bool ipv6 = direction.IPv6, send = direction.Send;
                // Support the known v2 IPv6/send schemas and compatible v1 IPv4 receive/UDP layouts.
                // v0 UDP lacks a usable payload PID; unknown schemas are not treated as zero bytes.
                if (e.EventDataLength < (ipv6 ? 44 : 20) || e.Version is < 1 or > 2 ||
                    (e.Version != 2 && (ipv6 || e is TcpIpSendTraceData)))
                {
                    discarded = true;
                    continue;
                }
                (string protocol, int size, IPAddress address, int port) = e switch
                {
                    // Classic TCP receive fields are local-to-remote like TCP send; UDP fields
                    // follow datagram direction. Verified with distinct source/destination socket ports.
                    TcpIpSendTraceData v when send && !ipv6 => ("TCP", v.size, v.daddr, v.dport),
                    TcpIpTraceData v when !send && !ipv6 => ("TCP", v.size, v.daddr, v.dport),
                    TcpIpV6SendTraceData v when send && ipv6 => ("TCP", v.size, v.daddr, v.dport),
                    TcpIpV6TraceData v when !send && ipv6 => ("TCP", v.size, v.daddr, v.dport),
                    UdpIpTraceData v when !ipv6 => ("UDP", v.size, send ? v.daddr : v.saddr, send ? v.dport : v.sport),
                    UpdIpV6TraceData v when ipv6 => ("UDP", v.size, send ? v.daddr : v.saddr, send ? v.dport : v.sport),
                    _ => ("", -1, IPAddress.None, 0),
                };
                if (size < 0) { discarded = true; continue; }
                totals.Add((int)attributed.ProcessIndex, e.TimeStampRelativeMSec, send, size, protocol, address.ToString(), port);
            }
        }
        return totals.Finish(confirmed, log.EventsLost != 0 || log.Truncated, discarded);
    }

    // Retransmit, copy, ACK, connect and disconnect opcodes never contribute to byte totals.
    internal static (bool Send, bool IPv6)? Classify(int opcode) => opcode switch
    {
        10 => (true, false),
        11 => (false, false),
        26 => (true, true),
        27 => (false, true),
        _ => null,
    };

    internal sealed record Bucket(double startMs, double endMs, long sentBytes, long receivedBytes);
    internal sealed record Peer(string protocol, string address, int port, long sentBytes, long receivedBytes);
    internal sealed record Result(bool available, string[] warnings, long sentBytes, long receivedBytes, Bucket[] buckets, Peer[] peers);

    internal sealed class Totals
    {
        private const int MaxBuckets = 240, MaxPeers = 16_384, DisplayPeers = 20;
        private readonly int index;
        private readonly double processStart, processEnd, start, end, width;
        private readonly (long Send, long Receive)[] counts;
        private readonly Dictionary<(string Protocol, string Address, int Port), (long Send, long Receive)> peers = new();
        private long sent, received;
        private bool any, peerCap;

        internal Totals(int index, double processStart, double processEnd, double start, double end)
        {
            this.index = index;
            this.processStart = processStart;
            this.processEnd = processEnd;
            this.start = start;
            this.end = end;
            // Use whole-second buckets and collapse very long windows into at most MaxBuckets bars.
            width = Math.Max(1, Math.Ceiling((end - start) / (MaxBuckets * 1000))) * 1000;
            counts = new (long, long)[(int)Math.Clamp(Math.Ceiling((end - start) / width), 1, MaxBuckets)];
        }

        // TraceLog.GetProcess may return the most recent PID entry even after its exit.
        internal bool Matches(int eventIndex, double time) => eventIndex == index &&
            time >= processStart && time < processEnd && time >= start && time < end;

        internal void Add(int eventIndex, double time, bool send, int size, string protocol, string address, int port)
        {
            if (!Matches(eventIndex, time)) return;
            any = true;
            int bucket = Math.Clamp((int)((time - start) / width), 0, counts.Length - 1);
            if (send) { sent += size; counts[bucket].Send += size; }
            else { received += size; counts[bucket].Receive += size; }
            var key = (protocol, address, port);
            if (!peers.TryGetValue(key, out var peer) && peers.Count >= MaxPeers)
            {
                peerCap = true;
                return;
            }
            peers[key] = send ? (peer.Send + size, peer.Receive) : (peer.Send, peer.Receive + size);
        }

        internal Result Finish(bool confirmed, bool incomplete, bool discarded)
        {
            var warnings = new List<string>();
            if (!confirmed) warnings.Add("ETL 缺少确认所选进程实例的进程启动或起始快照事件，未按 PID 推测网络数据。");
            else if (!any) warnings.Add("所选进程实例和区间内没有可用的网络收发事件；可能未采集网络数据，也可能没有发生可记录的收发。");
            else if (start < processStart || end > processEnd) warnings.Add("所选区间部分超出该进程实例的生命周期。");
            if (incomplete) warnings.Add("ETL 存在事件丢失或被截断，统计可能不完整。");
            if (discarded) warnings.Add("已跳过无法识别或不完整的网络事件格式。");
            if (peerCap) warnings.Add("对端统计达到容量上限，排名可能不完整；区间与分桶总量仍包含已匹配事件。");
            if (!confirmed || !any) return new(false, warnings.ToArray(), 0, 0, Array.Empty<Bucket>(), Array.Empty<Peer>());
            var buckets = counts.Select((c, i) => new Bucket(start + i * width, Math.Min(end, start + (i + 1) * width), c.Send, c.Receive)).ToArray();
            var top = peers.OrderByDescending(p => p.Value.Send + p.Value.Receive)
                .ThenBy(p => p.Key.Protocol, StringComparer.Ordinal).ThenBy(p => p.Key.Address, StringComparer.Ordinal).ThenBy(p => p.Key.Port)
                .Take(DisplayPeers).Select(p => new Peer(p.Key.Protocol, p.Key.Address, p.Key.Port, p.Value.Send, p.Value.Receive)).ToArray();
            return new(true, warnings.ToArray(), sent, received, buckets, top);
        }
    }
}
