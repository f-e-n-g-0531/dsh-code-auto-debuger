namespace Dsh.VisualStudio.Bridge;
// A returned collection is already evidence of creation, even when VS rejects
// the next Count/Item observation. Its opaque ID survives those failures.
internal sealed class OwnedBreakpointCreation(object returnedCollection, string? condition = null) : IDisposable
{
    private readonly object collection = returnedCollection;
    private object? breakpoint;
    public bool RequiresConditionCleanup { get; private set; }

    public void VerifyCondition()
    {
        if (condition == null) return;
        RequiresConditionCleanup = true;
        dynamic exact = new ComDispatch(Resolve());
        if (!string.Equals((string)exact.Condition, condition, StringComparison.Ordinal) ||
            (int)exact.ConditionType != (int)EnvDTE.dbgBreakpointConditionType.dbgBreakpointConditionTypeWhenTrue)
            throw new BridgeError("CONDITION_NOT_VERIFIED", "Visual Studio did not retain the requested condition");
        RequiresConditionCleanup = false;
    }
    private object Resolve()
    {
        if (breakpoint != null) return breakpoint;
        dynamic exact = new ComDispatch(collection);
        int count = collection is EnvDTE.Breakpoints typed ? typed.Count : (int)exact.Count;
        if (count != 1) throw new BridgeError("OUTCOME_UNKNOWN", "Returned creation collection does not contain exactly one breakpoint; inspect without repeating Add");
        breakpoint = collection is EnvDTE.Breakpoints typedItems ? typedItems.Item(1) : exact.Item(1);
        return breakpoint;
    }
    public object Observe(string id)
    {
        if (RequiresConditionCleanup)
            return new { breakpointId = id, created = true, bound = (bool?)null, conditionVerified = false, cleanupRequired = true, observationError = "Condition unverified and deletion unconfirmed. Remove this exact ID or inspect Visual Studio before resuming; do not repeat Add" };
        object resolved;
        try { resolved = Resolve(); }
        catch (Exception)
        {
            return new { breakpointId = id, created = true, pendingCreation = true, bound = (bool?)null, observationError = "Creation collection retained; Count/Item unavailable. Query listOwnedBreakpoints; do not repeat Add" };
        }
        using var scope = new ComScope();
        return VisualStudioSession.ObserveCreatedBreakpoint(id, resolved, scope, condition == null ? null : true);
    }
    public bool MatchesHit(object hit, ComScope scope)
    {
        var resolved = Resolve();
        if (ReferenceEquals(resolved, hit)) return true; // COM RCW identity in this STA
        dynamic exact = new ComDispatch(resolved);
        dynamic children = scope.Hold(exact.Children);
        int count = (int)children.Count;
        for (int i = 1; i <= Math.Min(count, 64); i++)
            if (ReferenceEquals(ExtendedAutomation.Raw((object)scope.Hold(children.Item(i))), hit)) return true;
        return false;
    }

    public void DeleteExact()
    {
        // Resolve only this Add return; never enumerate the global breakpoint list.
        ((dynamic)new ComDispatch(Resolve())).Delete();
    }
    public void Dispose() { Native.Release(breakpoint); Native.Release(collection); }
}
