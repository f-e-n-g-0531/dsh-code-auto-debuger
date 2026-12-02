using Microsoft.Diagnostics.Tracing;
using Microsoft.Diagnostics.Tracing.Etlx;
using Microsoft.Diagnostics.Tracing.Parsers.Kernel;

internal static class HeapAnalysis
{
    private const int MaxOperations = 300_000;
    private const int MaxRows = 50;
    private const int MaxFrames = 24;
    private const long MaxSafeInteger = (1L << 53) - 1;

    internal sealed record Bytes(decimal retainedBytes, decimal temporaryBytes, decimal removedBytes)
    {
        public decimal netBytes => retainedBytes - removedBytes;
    }

    internal sealed record Row(string[] stack, decimal retainedBytes, decimal temporaryBytes, decimal removedBytes)
    {
        public decimal netBytes => retainedBytes - removedBytes;
    }

    internal sealed record Result(bool available, List<string> warnings, Row[] rows, Bytes totals,
        int events, int eventsLost, double startMs, double endMs, bool partial,
        int missingStacks, int unmatchedOperations, int unsupportedEvents);

    private readonly record struct AllocationStack(TraceCallStack? Stack, double Time);

    internal static Result Analyze(TraceLog log, TraceProcess process, double start, double end,
        List<string> warnings, Func<TraceCodeAddress, double, string> symbolName)
    {
        if (!double.IsFinite(start) || !double.IsFinite(end) || start < 0 || start >= end ||
            end > log.SessionDuration.TotalMilliseconds + 0.000001)
            throw new ArgumentException("分析区间必须在录制时间内。");

        if (log.EventsLost != 0) warnings.Add("ETL 报告丢失事件，存活量、释放量和净变化仅反映可追踪的记录。");
        if (log.Truncated) warnings.Add("ETL 事件被截断，存活量、释放量和净变化可能不完整。");
        if (log.FirstTimeInversion != EventIndex.Invalid)
        {
            warnings.Add("ETL 事件时间乱序，无法可靠重放堆分配生命周期。");
            return new(false, warnings, [], new(0, 0, 0), 0, log.EventsLost, start, end, true, 0, 0, 0);
        }

        bool confirmed = false, rundown = false;
        foreach (var e in log.Events)
        {
            if (e is not ProcessTraceData || e.ProcessID != process.ProcessID ||
                e.Process()?.ProcessIndex != process.ProcessIndex) continue;
            if (e.Opcode == TraceEventOpcode.Start) { confirmed = true; break; }
            if (e.Opcode == TraceEventOpcode.DataCollectionStart) { confirmed = true; rundown = true; break; }
        }
        if (!confirmed)
        {
            warnings.Add("ETL 缺少确认所选进程实例的进程启动或起始快照事件，未按 PID 推测堆数据。");
            return new(false, warnings, [], new(0, 0, 0), 0, log.EventsLost, start, end, true, 0, 0, 0);
        }
        var processStart = process.StartTimeRelativeMsec;
        var processEnd = process.EndTimeRelativeMsec;
        var accumulator = new Lifetimes<AllocationStack>(start);
        int events = 0, examined = 0, unsupported = 0;
        bool capped = false;
        foreach (var e in log.Events)
        {
            var time = e.TimeStampRelativeMSec;
            if (time >= end || time >= processEnd) break;
            if (time < processStart) continue;
            if (e.ProviderGuid != HeapTraceProviderTraceEventParser.ProviderGuid ||
                e.ProcessID != process.ProcessID || e.Process()?.ProcessIndex != process.ProcessIndex) continue;
            int opcode = (int)e.Opcode;
            if (opcode is < 32 or > 36) continue; // Other provider opcodes describe heap ranges, locks, etc.
            if (examined++ >= MaxOperations) { capped = true; break; }
            int ptr = e.PointerSize;
            if (ptr is not (4 or 8)) { unsupported++; accumulator.InvalidateAll(); continue; }
            switch (e)
            {
                // Sizes match TraceEvent 3.1.21 HeapTraceProvider templates for 32- and 64-bit records.
                case HeapAllocTraceData a when Fits(e, 3 * ptr + 4) && a.HeapHandle != 0 && a.AllocAddress != 0 && ValidSize(a.AllocSize):
                    accumulator.Allocate(time, a.HeapHandle, a.AllocAddress, a.AllocSize,
                        new AllocationStack(e.CallStack(), time));
                    events++;
                    break;
                case HeapReallocTraceData r when Fits(e, 5 * ptr + 4) && r.HeapHandle != 0 &&
                    r.OldAllocAddress != 0 && r.NewAllocAddress != 0 && ValidSize(r.OldAllocSize) && ValidSize(r.NewAllocSize):
                    accumulator.Reallocate(time, r.HeapHandle, r.OldAllocAddress, r.NewAllocAddress,
                        r.OldAllocSize, r.NewAllocSize, new AllocationStack(e.CallStack(), time));
                    events++;
                    break;
                // A failed realloc (null new pointer) does not release the old block.
                case HeapReallocTraceData r when Fits(e, 5 * ptr + 4) && r.HeapHandle != 0 && r.OldAllocAddress != 0 && r.NewAllocAddress == 0:
                    events++;
                    break;
                case HeapFreeTraceData f when Fits(e, 2 * ptr + 4) && f.HeapHandle != 0 && f.FreeAddress != 0:
                    accumulator.Free(time, f.HeapHandle, f.FreeAddress);
                    events++;
                    break;
                case HeapCreateTraceData h when (Fits(e, ptr + 4) ||
                    (e.Version == 3 && e.EventDataLength == 4 * ptr + 4)) && h.HeapHandle != 0:
                    accumulator.Create(h.HeapHandle);
                    break;
                case HeapTraceData h when opcode == 35 && Fits(e, ptr) && h.HeapHandle != 0:
                    accumulator.Destroy(time, h.HeapHandle);
                    break;
                default:
                    // An undecodable lifecycle operation may have invalidated any live entry.
                    unsupported++;
                    accumulator.InvalidateAll();
                    break;
            }
        }

        if (capped)
        {
            warnings.Add($"堆事件达到 {MaxOperations:N0} 条处理上限，未重放到 B；可选择更早的 B 或使用更短的 ETL。");
            return new(false, warnings, [], new(0, 0, 0), events, log.EventsLost, start, end, true, 0, accumulator.Unmatched, unsupported);
        }
        if (process.ExitStatus != null && processEnd < end) accumulator.Exit(processEnd);
        accumulator.Finish();

        if (events == 0)
            warnings.Add("截至 B 未在所选进程实例中找到可用的 Windows HeapAlloc/Realloc/Free 事件；不能把无记录解释为零分配。");
        else
            warnings.Add("只统计 ETL 中观察到的生命周期，不是进程堆的完整快照；录制或堆事件启用前已存在的块通常不可追溯。");
        if (rundown) warnings.Add("该进程在录制开始时已存在，初始堆状态未知。");
        if (start < processStart || end > processEnd) warnings.Add("所选区间部分超出该进程实例的生命周期。");
        if (unsupported > 0) warnings.Add($"跳过 {unsupported} 个格式不受支持的堆生命周期事件，已丢弃此前无法继续确认的存活项。");
        if (accumulator.Unmatched > 0)
            warnings.Add($"有 {accumulator.Unmatched} 个操作找不到匹配的原分配或发生地址冲突；无法确认的原始字节不计入移除。");

        var byStack = new Dictionary<string, (string[] Stack, Counters Bytes)>(StringComparer.Ordinal);
        int missingStacks = 0;
        bool shortenedStacks = false;
        foreach (var (origin, bytes) in accumulator.ByOrigin)
        {
            if (origin.Stack == null) missingStacks++;
            var frames = new List<string>();
            var stack = origin.Stack;
            for (; stack != null && frames.Count < MaxFrames; stack = stack.Caller)
                frames.Add(symbolName(stack.CodeAddress, origin.Time));
            shortenedStacks |= stack != null;
            frames.Reverse();
            var key = string.Join("\0", frames);
            if (byStack.TryGetValue(key, out var known)) known.Bytes.Add(bytes);
            else byStack[key] = (frames.ToArray(), bytes);
        }
        if (missingStacks > 0) warnings.Add("部分堆分配没有 ETL 分配栈，归入无栈项；不使用 CPU 采样栈替代。");
        if (shortenedStacks) warnings.Add($"部分分配栈仅显示距分配点最近的 {MaxFrames} 层。");
        if (byStack.Count > MaxRows) warnings.Add($"仅显示前 {MaxRows} 组分配栈；总量包含未显示的组。");
        var totals = accumulator.Totals;
        if (totals.Retained > MaxSafeInteger || totals.Temporary > MaxSafeInteger || totals.Removed > MaxSafeInteger)
            warnings.Add("字节总数超出客户端整数精确表示范围，显示值可能舍入。");
        var rows = byStack.OrderByDescending(p => p.Value.Bytes.Retained)
            .ThenByDescending(p => p.Value.Bytes.Largest).ThenBy(p => p.Key, StringComparer.Ordinal)
            .Take(MaxRows).Select(p => new Row(p.Value.Stack, p.Value.Bytes.Retained,
                p.Value.Bytes.Temporary, p.Value.Bytes.Removed)).ToArray();
        bool partial = events == 0 || unsupported != 0 || log.EventsLost != 0 || log.Truncated ||
            accumulator.Unmatched != 0 || missingStacks != 0 || rundown;
        return new(events != 0, warnings, rows, new(totals.Retained, totals.Temporary, totals.Removed),
            events, log.EventsLost, start, end, partial, missingStacks, accumulator.Unmatched, unsupported);
    }

    private static bool ValidSize(long size) => size is >= 0 and <= MaxSafeInteger;
    private static bool Fits(TraceEvent e, int expected) =>
        e.Version is 0 or 2 && e.EventDataLength == expected;

    internal sealed class Counters
    {
        public decimal Retained, Temporary, Removed;
        public decimal Largest => Math.Max(Retained, Math.Max(Temporary, Removed));
        public void Add(Counters other)
        {
            Retained += other.Retained;
            Temporary += other.Temporary;
            Removed += other.Removed;
        }
    }

    // Pure lifetime accumulator. Each block contains ordered byte ranges: an optional unknown
    // prefix, followed by observed allocations and expansions. Realloc keeps the unchanged
    // prefix (even when the pointer moves); shrinking removes the newest ranges first.
    internal sealed class Lifetimes<T>(double start) where T : notnull
    {
        private sealed class Range(long bytes, bool added, T origin, Range? previous)
        {
            public long Bytes = bytes;
            public readonly bool Added = added;
            public readonly T Origin = origin;
            public readonly Range? Previous = previous;
        }

        private sealed class Block
        {
            public long Size;
            public Range? Newest;
        }

        private readonly Dictionary<ulong, Dictionary<ulong, Block>> heaps = new();
        public readonly Dictionary<T, Counters> ByOrigin = new();
        public readonly Counters Totals = new();
        public int Unmatched { get; private set; }

        private Dictionary<ulong, Block> GetHeap(ulong heap)
        {
            if (!heaps.TryGetValue(heap, out var blocks)) heaps.Add(heap, blocks = new());
            return blocks;
        }

        public void Allocate(double time, ulong heap, ulong address, long bytes, T origin)
        {
            var blocks = GetHeap(heap);
            if (blocks.ContainsKey(address)) Unmatched++; // Missing end: do not invent a release.
            blocks[address] = new Block { Size = bytes, Newest = bytes > 0 ? new(bytes, time >= start, origin, null) : null };
        }

        public void Reallocate(double time, ulong heap, ulong oldAddress, ulong address, long oldBytes, long bytes, T origin)
        {
            var blocks = GetHeap(heap);
            if (!blocks.Remove(oldAddress, out var block) || block.Size != oldBytes)
            {
                Unmatched++;
                // The event gives the old size immediately before realloc, but not when those bytes
                // were allocated. Preserve their unknown attribution through the resize.
                block = new Block { Size = oldBytes };
            }
            if (blocks.ContainsKey(address)) Unmatched++;
            if (bytes < oldBytes) Release(block, oldBytes - bytes, time >= start);
            else if (bytes > oldBytes) block.Newest = new(bytes - oldBytes, time >= start, origin, block.Newest);
            block.Size = bytes;
            blocks[address] = block;
        }

        public void Free(double time, ulong heap, ulong address)
        {
            if (!heaps.TryGetValue(heap, out var blocks) || !blocks.Remove(address, out var block))
            {
                Unmatched++;
                return;
            }
            if (time >= start) Release(block, block.Size, true);
        }

        public void Create(ulong heap)
        {
            if (heaps.Remove(heap, out var blocks) && blocks.Count > 0) Unmatched++;
        }

        public void Destroy(double time, ulong heap)
        {
            if (!heaps.Remove(heap, out var blocks) || time < start) return;
            foreach (var block in blocks.Values) Release(block, block.Size, true);
        }

        public void Exit(double time)
        {
            if (time >= start)
                foreach (var blocks in heaps.Values)
                    foreach (var block in blocks.Values) Release(block, block.Size, true);
            heaps.Clear();
        }

        public void InvalidateAll() => heaps.Clear();

        public void Finish()
        {
            foreach (var blocks in heaps.Values)
                foreach (var block in blocks.Values)
                    for (var range = block.Newest; range != null && range.Added; range = range.Previous)
                    {
                        Stats(range.Origin).Retained += range.Bytes;
                        Totals.Retained += range.Bytes;
                    }
        }

        private void Release(Block block, long bytes, bool inWindow)
        {
            while (bytes > 0 && block.Newest is { } range)
            {
                long consumed = Math.Min(range.Bytes, bytes);
                if (inWindow)
                {
                    var stats = Stats(range.Origin);
                    if (range.Added) { stats.Temporary += consumed; Totals.Temporary += consumed; }
                    else { stats.Removed += consumed; Totals.Removed += consumed; }
                }
                bytes -= consumed;
                range.Bytes -= consumed;
                if (range.Bytes == 0) block.Newest = range.Previous;
            }
        }

        private Counters Stats(T origin)
        {
            if (!ByOrigin.TryGetValue(origin, out var counts)) ByOrigin[origin] = counts = new();
            return counts;
        }
    }
}
