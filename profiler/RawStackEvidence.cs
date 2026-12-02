using System.Text.Json;
using Microsoft.Diagnostics.Tracing;
using Microsoft.Diagnostics.Tracing.Etlx;
using Microsoft.Diagnostics.Tracing.Parsers.Kernel;

internal static class RawStackEvidence
{
    private const int MaxFrames = 512;
    private const int MaxPageEvents = 4096;
    // Reserve space for JSON delimiters, the bounded metadata envelope and the final newline.
    private const int EventBudget = 2 * 1024 * 1024 - 8192;
    private const long MaxSafeInteger = (1L << 53) - 1;

    private sealed record Operation(string type, string? heapId = null, string? addressId = null,
        string? oldAddressId = null, long? bytes = null, long? oldBytes = null, int? sampleCount = null);

    private sealed record StackEvent(int eventIndex, double timeMs, int threadId, string type, string? heapId,
        string? addressId, string? oldAddressId, long? bytes, long? oldBytes, int? sampleCount,
        string[] frames, bool stackMissing, bool stackTruncated);

    internal static object Read(TraceLog log, TraceProcess process, AnalysisEntry.OfflineSymbols symbols,
        double start, double end, string kind, int offset, int limit)
    {
        if (end > log.SessionDuration.TotalMilliseconds + 0.000001)
            throw new ArgumentException("分析区间必须在录制时间内。");

        var warnings = new List<string>();
        if (log.EventsLost != 0) warnings.Add("ETL 报告丢失事件，事件与调用栈可能不完整。");
        if (log.Truncated) warnings.Add("ETL 事件已截断。");
        if (log.FirstTimeInversion != EventIndex.Invalid) warnings.Add("ETL 事件时间乱序；分页顺序为原始事件顺序。");
        bool confirmed = log.Events.Any(e => e is ProcessTraceData &&
            e.Opcode is TraceEventOpcode.Start or TraceEventOpcode.DataCollectionStart && BelongsTo(e, process));
        if (!confirmed) warnings.Add("ETL 缺少确认所选进程实例的启动或起始快照事件；未按 PID 推测数据。");

        var events = new List<StackEvent>();
        int seen = 0, remaining = EventBudget;
        int? nextOffset = null;
        limit = Math.Min(limit, MaxPageEvents);
        if (confirmed)
        {
            foreach (var e in log.Events)
            {
                var time = e.TimeStampRelativeMSec;
                if (time >= end && log.FirstTimeInversion == EventIndex.Invalid) break;
                if (time < start || time >= end || time < process.StartTimeRelativeMsec ||
                    time >= process.EndTimeRelativeMsec) continue;

                var cpu = e as SampledProfileTraceData;
                if (kind == "cpu" ? cpu == null : e.ProviderGuid != HeapTraceProviderTraceEventParser.ProviderGuid)
                    continue;
                if (!BelongsTo(e, process)) continue;
                var operation = kind == "cpu"
                    ? cpu is { ExecutingDPC: false, ExecutingISR: false, NonProcess: false }
                        ? new Operation("cpu-sample", sampleCount: cpu.Count) : null
                    : ReadHeapOperation(e);
                if (operation == null || seen++ < offset) continue;
                if (events.Count == limit) { nextOffset = offset + events.Count; break; }

                var stack = e.CallStack();
                bool stackMissing = stack == null;
                var frames = new List<string>();
                if (cpu != null && (stack == null || stack.CodeAddress.Address != cpu.InstructionPointer))
                {
                    var ip = cpu.IntructionPointerCodeAddress();
                    frames.Add(ip != null && ip.Address == cpu.InstructionPointer
                        ? symbols.ResolveRawFrame(ip, time) : Id(cpu.InstructionPointer));
                }
                for (; stack != null && frames.Count < MaxFrames; stack = stack.Caller)
                    frames.Add(symbols.ResolveRawFrame(stack.CodeAddress, time));
                var row = new StackEvent((int)e.EventIndex, time, e.ThreadID, operation.type, operation.heapId,
                    operation.addressId, operation.oldAddressId, operation.bytes, operation.oldBytes, operation.sampleCount,
                    frames.ToArray(), stackMissing, stack != null);
                // Same serializer/default encoding as the CLI writer; characters may use JSON escape sequences.
                int bytes = JsonSerializer.SerializeToUtf8Bytes(row).Length + 1;
                if (bytes > remaining)
                {
                    if (events.Count == 0) throw new InvalidOperationException("逐事件调用栈超出输出预算。");
                    nextOffset = offset + events.Count;
                    break;
                }
                remaining -= bytes;
                events.Add(row);
            }
        }
        if (confirmed && seen == 0) warnings.Add("所选区间没有记录到该进程实例的此类事件；不能解释为零活动。");
        if (events.Any(e => e.stackMissing)) warnings.Add("本页部分事件没有 ETL 调用栈，不使用其他事件的栈补齐。");
        if (events.Any(e => e.stackTruncated)) warnings.Add($"本页部分调用栈超过 {MaxFrames} 帧，已显式标记截断。");
        int unsupportedEvents = events.Count(e => e.type == "heap-unsupported");
        if (unsupportedEvents != 0) warnings.Add("本页部分 Windows 堆事件格式不受支持，未读取堆标识或字节数。");
        if (symbols.IndexIncomplete) warnings.Add("本地 PDB 目录扫描不完整。");
        if (symbols.Matched != 0) warnings.Add("源码行使用 ETL 中记录的地址；上层帧为返回地址，不保证指向调用指令。");
        double interval = log.SampleProfileInterval.TotalMilliseconds;
        return new
        {
            kind, processIndex = (int)process.ProcessIndex, pid = process.ProcessID,
            startMs = start, endMs = end, offset, nextOffset, eventsLost = log.EventsLost, traceTruncated = log.Truncated,
            processConfirmed = confirmed, available = seen != 0, unsupportedEvents, frameOrder = "leaf-first",
            intervalMs = kind == "cpu" && interval > 0 ? (double?)interval : null,
            matchedPdbs = symbols.Matched, warnings, events
        };
    }

    private static bool BelongsTo(TraceEvent e, TraceProcess process) =>
        e.ProcessID == process.ProcessID && e.Process()?.ProcessIndex == process.ProcessIndex;

    private static Operation? ReadHeapOperation(TraceEvent e)
    {
        int opcode = (int)e.Opcode;
        if (opcode is < 32 or > 36) return null;
        int ptr = e.PointerSize;
        if (ptr is not (4 or 8)) return new("heap-unsupported");
        // Guard typed payload access with the layouts supported by TraceEvent 3.1.21.
        return e switch
        {
            HeapAllocTraceData a when Fits(e, 3 * ptr + 4) && a.HeapHandle != 0 =>
                new("heap-alloc", Id(a.HeapHandle), MaybeId(a.AllocAddress), bytes: Size(a.AllocSize)),
            HeapReallocTraceData r when Fits(e, 5 * ptr + 4) && r.HeapHandle != 0 =>
                new("heap-realloc", Id(r.HeapHandle), MaybeId(r.NewAllocAddress), MaybeId(r.OldAllocAddress),
                    Size(r.NewAllocSize), Size(r.OldAllocSize)),
            // The Free record has no size field. Do not infer a size from an unmatched or reused address.
            HeapFreeTraceData f when Fits(e, 2 * ptr + 4) && f.HeapHandle != 0 =>
                new("heap-free", Id(f.HeapHandle), MaybeId(f.FreeAddress)),
            HeapCreateTraceData h when (Fits(e, ptr + 4) ||
                (e.Version == 3 && e.EventDataLength == 4 * ptr + 4)) && h.HeapHandle != 0 =>
                new("heap-create", Id(h.HeapHandle)),
            HeapTraceData h when opcode == 35 && Fits(e, ptr) && h.HeapHandle != 0 =>
                new("heap-destroy", Id(h.HeapHandle)),
            _ => new("heap-unsupported")
        };
    }

    private static bool Fits(TraceEvent e, int expected) => e.Version is 0 or 2 && e.EventDataLength == expected;
    private static long? Size(long size) => size is >= 0 and <= MaxSafeInteger ? size : null;
    private static string Id(ulong value) => $"0x{value:X}";
    private static string? MaybeId(ulong value) => value == 0 ? null : Id(value);
}
