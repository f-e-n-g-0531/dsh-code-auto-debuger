using System.Runtime.InteropServices;
using System.Text.Json;
namespace Dsh.VisualStudio.Bridge;
public sealed class ObservationFailure
{
    public object Children => throw new COMException("busy", unchecked((int)0x8001010A));
    public int Type => throw new COMException("type unavailable");
}
public sealed class TypeObservationFailure
{
    public object Children => new EmptyChildren();
    public int Type => throw new COMException("type unavailable");
}
public sealed class EmptyChildren { public int Count => 0; }
public sealed class CreatedBreakpoint
{
    public int Deleted; public bool DeleteFails;
    public string Condition { get; set; } = ""; public int ConditionType { get; set; } = 1;
    public object Children => new EmptyChildren(); public int Type => 2;
    public void Delete() { if (DeleteFails) throw new COMException("Delete failed"); Deleted++; }
}
public sealed class FakeAddCollection
{
    public int Calls; public string? SentCondition; public int SentConditionType;
    public bool DropCondition; public FailingCreationCollection Returned = new();
    public object Add(string function, string file, int line, int column, string condition, int conditionType, string language, string data, int dataCount, string address, int hitCount, int hitCountType)
    {
        Calls++; SentCondition = condition; SentConditionType = conditionType;
        Returned.Created.Condition = DropCondition ? "" : condition;
        Returned.Created.ConditionType = conditionType;
        return Returned;
    }
}
public sealed class FailingCreationCollection
{
    public bool CountBusy; public bool ItemBusy; public int ItemCalls; public CreatedBreakpoint Created = new();
    public int Count => CountBusy ? throw new COMException("Count busy") : 1;
    public object Item(int index) { ItemCalls++; if(ItemBusy) throw new COMException("Item busy"); return Created; }
}
internal static class Harness
{
    public static void Main()
    {
        using var scope = new ComScope();
        using var session = new VisualStudioSession();
        var original = new Target("original", 1, "1", "original.sln", "17.0");
        var candidate = new Target("new", 2, "2", "new.sln", "17.0");
        Func<string> failedObservation = () => throw new COMException("observation failed");
        var targetField = typeof(VisualStudioSession).GetField("target", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance)!;
        void RejectCandidate(Target? expected)
        {
            try { session.BindCandidate(new object(), candidate, failedObservation); throw new Exception("Expected COM failure"); }
            catch (COMException) { }
            if (!Equals(targetField.GetValue(session), expected)) throw new Exception("Connection changed despite failed observation");
        }
        RejectCandidate(null);
        session.BindCandidate(new object(), original, () => "design");
        RejectCandidate(original);
        session.BindCandidate(new object(), candidate, () => "break");
        if (!Equals(targetField.GetValue(session), candidate)) throw new Exception("Valid candidate not committed");
        if (ExtendedAutomation.Position(new object()) != null) throw new Exception("Optional extended stack location was fabricated");
        var value = JsonSerializer.SerializeToElement(VisualStudioSession.ObserveCreatedBreakpoint("created-id", new ObservationFailure(), scope));
        if (value.GetProperty("breakpointId").GetString() != "created-id" || !value.GetProperty("created").GetBoolean() || value.GetProperty("bound").ValueKind != JsonValueKind.Null || value.GetProperty("observationError").GetString() == null) throw new Exception("Partial add lost identity");
        var typeFailure = JsonSerializer.SerializeToElement(VisualStudioSession.ObserveCreatedBreakpoint("type-id", new TypeObservationFailure(), scope));
        if (typeFailure.GetProperty("breakpointId").GetString() != "type-id" || typeFailure.GetProperty("bound").ValueKind != JsonValueKind.Null) throw new Exception("Type failure lost identity");
        if (new NoRetryFilter().RetryRejectedCall(0,0,2) != -1) throw new Exception("Busy replay allowed");
        foreach(bool failCount in new[]{true,false})
        {
            var returned = new FailingCreationCollection { CountBusy = failCount, ItemBusy = !failCount };
            using var creation = new OwnedBreakpointCreation(returned);
            var pending = JsonSerializer.SerializeToElement(creation.Observe("opaque-id"));
            if(pending.GetProperty("breakpointId").GetString() != "opaque-id" || !pending.GetProperty("pendingCreation").GetBoolean()) throw new Exception("Pending creation lost ID");
            returned.CountBusy=false; returned.ItemBusy=false;
            var recovered = JsonSerializer.SerializeToElement(creation.Observe("opaque-id"));
            if(!recovered.GetProperty("bound").GetBoolean()) throw new Exception("Read-only resolve failed");
            creation.DeleteExact();
            if(returned.Created.Deleted != 1) throw new Exception("Exact creation remove failed");
        }
        static string? ParseCondition(string json) => Protocol.BreakpointCondition(JsonSerializer.Deserialize<JsonElement>(json));
        if (ParseCondition("{}") != null ||
            ParseCondition("""{"condition":{"field":"item.id","operator":"==","value":-2147483648}}""") != "item.id == -2147483648" ||
            ParseCondition("""{"condition":{"field":"enabled","operator":"!=","value":false}}""") != "enabled != false")
            throw new Exception("Unexpected condition compilation");
        foreach (string json in new[] {
            """{"condition":{"field":"item.Get()","operator":"==","value":1}}""",
            """{"condition":{"field":"item:id","operator":"==","value":1}}""",
            """{"condition":{"field":"item","operator":"==","value":"1"}}""",
            """{"condition":{"field":"item","operator":"==","value":2147483648}}""",
            """{"condition":{"field":"item","operator":"==","value":1.5}}""",
            """{"condition":{"field":"item","field":"other","operator":"==","value":1}}"""
        })
        {
            try { ParseCondition(json); throw new Exception("Invalid condition accepted"); }
            catch (BridgeError e) when (e.Code == "INVALID_REQUEST") { }
        }
        foreach (var scenario in new[] { "verified", "removed", "retained" })
        {
            using var conditionSession = new VisualStudioSession();
            var fake = new FakeAddCollection { DropCondition = scenario != "verified" };
            fake.Returned.Created.DeleteFails = scenario == "retained";
            var result = JsonSerializer.SerializeToElement(conditionSession.AddOwnedBreakpoint(fake, "fixture.cs", 7, "item.id == 42"));
            if (fake.Calls != 1 || fake.SentCondition != "item.id == 42" || fake.SentConditionType != 1 ||
                result.GetProperty("conditionVerified").GetBoolean() != (scenario == "verified"))
                throw new Exception("Conditional Add or observation incorrect");
            var listed = JsonSerializer.SerializeToElement(conditionSession.Execute(Protocol.Parse("""{"protocol":1,"id":1,"method":"listOwnedBreakpoints"}"""))).GetProperty("breakpoints");
            if (listed.GetArrayLength() != (scenario == "removed" ? 0 : 1) ||
                fake.Returned.Created.Deleted != (scenario == "removed" ? 1 : 0))
                throw new Exception("Unexpected cleanup/ownership outcome");
            if (scenario == "retained" && (!result.GetProperty("cleanupRequired").GetBoolean() ||
                listed[0].GetProperty("breakpointId").GetString() != result.GetProperty("breakpointId").GetString()))
                throw new Exception("Cleanup recovery ID lost");
        }
        // Arbitrary matching test GUID, not a claimed built-in transport GUID.
        const string transportId = "{11111111-2222-3333-4444-555555555555}";
        foreach(var qualifier in new[]{"", ".", Environment.MachineName, "localhost", "127.0.0.1", "::1"}) VisualStudioSession.RequireLocalTransport(transportId, transportId, qualifier);
        foreach(var qualifier in new[]{"other-machine", "192.0.2.10", Environment.MachineName + ":4026"})
        {
            try { VisualStudioSession.RequireLocalTransport(transportId, transportId, qualifier); throw new Exception("Remote accepted"); }
            catch(BridgeError e) when(e.Code == "LOCALITY_UNVERIFIED") { }
        }
        try { VisualStudioSession.RequireLocalTransport(transportId, Guid.NewGuid().ToString(), ""); throw new Exception("Nonlocal transport accepted"); }
        catch(BridgeError e) when(e.Code == "LOCALITY_UNVERIFIED") { }
        if(!VisualStudioSession.IsBusy(new COMException("busy", unchecked((int)0x8001010A)))) throw new Exception("Busy misclassified");
        Console.WriteLine("PASS Count/Item/Children/Type recovery, exact remove, local transport/qualifier remote gates and busy no-replay");
    }
}
