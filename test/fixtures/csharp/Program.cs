using System.Runtime.CompilerServices;

internal static class Program
{
    private static int evaluations;
    // Explicit evaluation of RiskyValue changes state. Snapshots must not read it.
    public static int RiskyValue => ++evaluations;
    [MethodImpl(MethodImplOptions.NoInlining)]
    private static int Add(int left, int right)
    {
        int sum = left + right; // BREAKPOINT: known locals left=20, right=22
        return sum;
    }
    [MethodImpl(MethodImplOptions.NoInlining)]
    private static int Apply(int id)
    {
        int result = id + 1; // CONDITIONAL_STOP: first id=7, then id=42
        return result;
    }
    [MethodImpl(MethodImplOptions.NoInlining)]
    private static int NonTargetCall() => Apply(7);
    [MethodImpl(MethodImplOptions.NoInlining)]
    private static int TargetCall() => Apply(42);
    private static void Main()
    {
        Console.WriteLine("Fixture PID=" + Environment.ProcessId);
        Console.WriteLine(NonTargetCall());
        Console.WriteLine(TargetCall());
        for (int i = 0; i < 120; ++i)
        {
            Console.WriteLine(Add(20, 22));
            Thread.Sleep(500);
        }
    }
}
