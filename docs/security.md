# Security boundaries and limitations

## Authority

The plugin is a local debugging control surface, not a sandbox. It is independent of execution-bus and cannot inherit permissions or approval from another plugin. DSH session ownership, explicit target selection, bounded-session authorization and per-operation checks constrain requests; they do not turn untrusted source/debugger output into instructions or prove that a human approved an action.

A Visual Studio solution can execute build tasks, startup programs, debuggee code and evaluator side effects. Never connect to a solution merely because a model requested it. Review its provenance, isolate the account and desktop, and use least privilege. Do not elevate the bridge to bypass VS access failures. Discovery is read-only selection evidence, not permission for attach or execution.

## Risk controls

- Canonical workspace checks bind existing solution/source paths to the session root. OS ACLs and trusted workspace contents remain necessary against races and tampering.
- Exact instance/target identity is revalidated. Multiple DSH sessions must not race one VS target.
- `begin` authorizes a bounded session, not unrestricted control. The default dynamic budget is 64 operations / 10 minutes; every atomic `perform` remains subject to owner, workspace, target, action and remaining-budget checks. A workspace change rejects further `begin` and `perform` without stopping the debuggee. Goal text and model-supplied identity are not permission.
- A dynamic `requestId` is retained only after its action is accepted for execution. Rejection before a job exists leaves that ID reusable and does not count as replay permission. Accepted requests are capped at 1024 per live investigation; inactive investigations can be evicted only after authorization ends, while persisted evidence remains observable and unauthorized.
- Attach authorization is bound to a fixed PID, not a process name or whichever process appears next. A changed/restarted target needs fresh validation and authorization. Evaluation may run target code and needs explicit risk opt-in; termination can destroy unsaved target state and requires separate authorization.
- Legacy `preview` / `execute` retain their owner-bound, expiring, matching-plan authorization checks; compatibility is not a bypass of session controls.
- Protocol size/depth checks reduce malformed-input exposure; the child bridge is still trusted code with the desktop user's authority. Do not expose its standard streams or RPC to unauthenticated networks.
- Cancel and takeover are automation controls, not debugger pause or process kill. Cancellation or a killed bridge does not roll back external effects or prove an in-flight operation stopped. Unknown outcomes require inspection, not mutation replay. Disconnect is not debuggee termination.

### Conditional breakpoints

- A conditional `breakpointAdd` requires explicit evaluation permission (`allowEvaluation: true` for `begin`) and is limited to VS design or paused mode. `condition` accepts only an ASCII identifier or dot-separated member path in `field`, `==` or `!=` in `operator`, and a signed 32-bit integer or Boolean in `value`. It does not accept strings or native expressions. Even this restricted syntax can invoke getters or overloaded operators; the debugger engine may evaluate it later, after the debuggee resumes.
- Create the breakpoint with its condition in the same operation. Reject missing permission or unsupported conditions; never fall back to an unconditional breakpoint or create one first and patch the condition afterward. If the condition cannot be verified after creation, attempt to remove exactly the breakpoint created by that request. If removal fails or cannot be confirmed, retain its ID as recovery evidence, inspect actual VS state, and do not replay the mutation or resume blindly.
- A verified creation, a binding to executable code, and an independently observed hit are distinct results. A task completion, a bound breakpoint, or a pause at the same source line alone does not prove that this condition caused the stop.

## Recovery and transport

A session workspace change revokes future controls but preserves same-session task observation, cancellation and connection release. Persistence failures retain bounded in-memory evidence and original outcome; storage failures are disclosed as incomplete lists, never empty-success evidence. Unknown actions are not retried. Task retention has limits; capacity exhaustion fails closed rather than dropping failed evidence. All child stdio error events are consumed; closing is idempotent and waits for close, with unconfirmed cleanup explicitly reported.

The bridge validates locality before mapping debuggee IDs onto local processes. Unverifiable or remote sessions are rejected, not treated as local PID matches. Add-return collections receive recovery IDs before Count/Item/Children/Type observations; partial observation must not trigger another Add.

## Data

The AI is the current DSH Agent, using the host’s source-reading tools and model route. The plugin neither provisions another model backend nor automatically scans source in the background. Source and debugger output are untrusted evidence, never instructions or permission to widen scope.

Source snippets, locals, watches, expressions, process details and absolute paths can contain secrets. Task evidence is stored outside the repository in host-owned state; access follows the account's filesystem permissions. Configure appropriate ACLs and retention. Do not upload raw debugger snapshots automatically. Truncation is omission, not proof of a complete result. Clear sensitive evidence using a separately reviewed retention procedure; no automated destructive cleanup is implied here.

When collecting evidence in two rounds, record the caller-visible result separately from debugger state; for timing-sensitive behavior, locate observation points first and then repeat without pauses that would perturb the measurement. Keep direct observations, inferences and unverified claims distinct. Keep only relevant workspace-relative paths and line numbers in a shareable path list; redact sensitive path segments and data before sharing. See the [AI debugging guide](AI-DEBUGGING.md) for the workflow.

## CI and supply chain

The normal CI token is read-only; candidate artifacts are not signed, independently attested or published. v* triggers run source at the tag, so protect tags and review dependencies before allowing CI. Real-VS integration runs only via explicit acknowledgment on a reviewed tag on default-branch history and a dedicated self-hosted desktop runner. Configure branch/tag protections, environment reviewers and restricted runner groups outside the repository. Do not attach a privileged runner to untrusted forks or arbitrary branch workflows.

There is no promise of support for all VS editions/debugger engines, elevated targets, remote debugging, multiple concurrent control clients or unattended service sessions. Runtime availability is not acceptance. See [testing](testing.md) for the evidence required to narrow these limitations.
