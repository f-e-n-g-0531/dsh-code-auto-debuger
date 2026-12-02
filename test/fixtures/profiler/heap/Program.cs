// Controlled replay of the production accumulator; no capture, IFEO, or elevation.
static void Check(HeapAnalysis.Counters actual, decimal retained, decimal temporary, decimal removed)
{
    if (actual.Retained != retained || actual.Temporary != temporary || actual.Removed != removed)
        throw new Exception($"Expected ({retained}, {temporary}, {removed}), got ({actual.Retained}, {actual.Temporary}, {actual.Removed}).");
}

var a = new HeapAnalysis.Lifetimes<string>(10);
a.Allocate(1, 1, 0x100, 100, "baseline");
a.Allocate(5, 1, 0x200, 50, "before A");
a.Free(9, 1, 0x200);
a.Allocate(10, 1, 0x200, 40, "at A");
a.Allocate(12, 2, 0x200, 6, "same address, different heap");
a.Reallocate(13, 1, 0x100, 0x300, 100, 150, "move and grow");
a.Reallocate(14, 1, 0x300, 0x300, 150, 120, "shrink growth");
a.Reallocate(15, 1, 0x300, 0x300, 120, 80, "shrink past growth");
a.Free(16, 1, 0x200);
a.Allocate(17, 1, 0x200, 8, "address reused after free");
a.Free(18, 1, 0x300);
a.Finish();
Check(a.ByOrigin["baseline"], 0, 0, 100);
Check(a.ByOrigin["at A"], 0, 40, 0);
Check(a.ByOrigin["same address, different heap"], 6, 0, 0);
Check(a.ByOrigin["move and grow"], 0, 50, 0);
Check(a.ByOrigin["address reused after free"], 8, 0, 0);
Check(a.Totals, 14, 90, 100);
if (a.Unmatched != 0 || a.ByOrigin.ContainsKey("before A")) throw new Exception("Incorrect pre-A replay");

var b = new HeapAnalysis.Lifetimes<string>(10);
b.Reallocate(10, 9, 0x100, 0x200, 100, 140, "unknown baseline growth");
b.Free(11, 9, 0x200);
b.Free(12, 9, 0xA00);
b.Allocate(13, 9, 0x300, 100, "invalidated");
b.InvalidateAll();
b.Free(14, 9, 0x300);
b.Allocate(15, 9, 0x400, 200, "old size mismatch");
b.Reallocate(16, 9, 0x400, 0x400, 120, 150, "verified growth after mismatch");
b.Allocate(17, 9, 0x500, 70, "displaced allocation");
b.Allocate(18, 9, 0x500, 1, "duplicate address");
b.Destroy(19, 9);
b.Finish();
Check(b.ByOrigin["unknown baseline growth"], 0, 40, 0);
Check(b.ByOrigin["verified growth after mismatch"], 0, 30, 0);
Check(b.ByOrigin["duplicate address"], 0, 1, 0);
Check(b.Totals, 0, 71, 0);
if (b.Unmatched != 5) throw new Exception("Expected five incomplete or conflicting operations");

var c = new HeapAnalysis.Lifetimes<string>(10);
c.Allocate(1, 1, 0x100, 60, "destroyed baseline");
c.Allocate(2, 2, 0x100, 80, "process teardown");
c.Allocate(11, 1, 0x200, 20, "destroyed new");
c.Destroy(12, 1);
c.Create(1);
c.Allocate(13, 1, 0x100, 10, "recreated heap");
c.Exit(14);
c.Finish();
Check(c.Totals, 0, 30, 140);
Check(c.ByOrigin["destroyed baseline"], 0, 0, 60);
Check(c.ByOrigin["recreated heap"], 0, 10, 0);
Check(c.ByOrigin["process teardown"], 0, 0, 80);

Console.WriteLine("Heap lifetime smoke passed (realloc, address reuse, unknown baseline, and teardown).");
