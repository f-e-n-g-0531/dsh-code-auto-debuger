using System.Diagnostics;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

internal static class ProcessMemorySampling
{
    private const int IntervalMs = 250;
    private const ulong MaxSafeJsonInteger = (1UL << 53) - 1;

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessMemoryCountersEx
    {
        public uint Size;
        public uint PageFaultCount;
        public nuint PeakWorkingSetSize;
        public nuint WorkingSetSize;
        public nuint QuotaPeakPagedPoolUsage;
        public nuint QuotaPagedPoolUsage;
        public nuint QuotaPeakNonPagedPoolUsage;
        public nuint QuotaNonPagedPoolUsage;
        public nuint PagefileUsage;
        public nuint PeakPagefileUsage;
        public nuint PrivateUsage;
    }

    [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetProcessTimes(SafeProcessHandle process, out long creation,
        out long exit, out long kernel, out long user);

    [DllImport("kernel32.dll", ExactSpelling = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool K32GetProcessMemoryInfo(SafeProcessHandle process,
        ref ProcessMemoryCountersEx counters, uint size);

    internal static DateTime GetStartTime(SafeProcessHandle process)
    {
        if (!GetProcessTimes(process, out long creation, out _, out _, out _))
            throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        return DateTime.FromFileTimeUtc(creation);
    }

    internal static object Capture(Process target, SafeProcessHandle handle, int durationMs, CancellationToken stop)
    {
        int slots = durationMs / IntervalMs;
        var samples = new List<object>(slots);
        int nextSlot = 0;
        bool memoryApiAvailable = true;
        var clock = Stopwatch.StartNew();
        while (!stop.IsCancellationRequested)
        {
            long elapsedMs = clock.ElapsedMilliseconds;
            if (elapsedMs >= durationMs) break;

            int slot = (int)(elapsedMs / IntervalMs);
            if (slot >= nextSlot)
            {
                // If scheduling skips slots, do not fill the gap with a burst of stale data.
                nextSlot = slot + 1;
                if (memoryApiAvailable)
                {
                    try
                    {
                        var counters = new ProcessMemoryCountersEx { Size = (uint)Marshal.SizeOf<ProcessMemoryCountersEx>() };
                        if (K32GetProcessMemoryInfo(handle, ref counters, counters.Size) &&
                            counters.WorkingSetSize <= MaxSafeJsonInteger && counters.PrivateUsage <= MaxSafeJsonInteger)
                            samples.Add(new { elapsedMs, workingSetBytes = (ulong)counters.WorkingSetSize, privateBytes = (ulong)counters.PrivateUsage });
                    }
                    catch (Exception e) when (e is EntryPointNotFoundException or DllNotFoundException or MarshalDirectiveException)
                    {
                        // An unavailable counter API must not interrupt the ETW recording.
                        memoryApiAvailable = false;
                    }
                }
            }

            // Slice the existing wait, using an absolute deadline rather than adding
            // sampling latency to each interval. The last interval never takes a sample at the deadline.
            int waitMs = (int)Math.Max(0, nextSlot * IntervalMs - clock.ElapsedMilliseconds);
            if (target.WaitForExit(waitMs)) throw Interrupted();
        }

        if (stop.IsCancellationRequested || target.WaitForExit(0)) throw Interrupted();
        return new { durationMs, missedSamples = slots - samples.Count, samples };
    }

    private static InvalidOperationException Interrupted() => new("目标退出或采集取消，未生成报告。");
}
