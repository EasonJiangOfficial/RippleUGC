# Ready-post coordinator: integration boundary

`submitReadySwelloPost` composes the existing atomic authorizer with the existing
one-attempt dispatcher. Shared creation/enqueue now route mapped, ready posts to
it behind the existing default-off dispatch gate. This is not a live cutover.
(That gate is the admin kill switch `SiteSettings.swelloEnabled` since
2026-09-11, seeded OFF; it was `SWELLO_SCHEDULE_DISPATCH_ENABLED` here.)
Current scope is plain Instagram; unsupported account
types, comments, covers and settings return an explicit blocked reason.

## Credit semantics, stated precisely

The authorizer commits the existing debit together with every target intent and
transport ownership before the first HTTP call. Provider acceptance is separate.
Unknown outcomes stay charged and pending, without blind refunds or re-POSTs.
This preserves the existing local ledger policy; it is NOT a claim that credits
are debited only after provider acceptance. The recovered scheduling reference
says billing stays on Ripple's existing side. Do not silently change ledger
timing based on an earlier agent's inferred requirement.

## Implemented caller boundary and remaining rollout work

1. Implemented `lib/scheduling/enqueue.ts`: select before legacy charge/handoff.
   The explicit Swello result never falls through to Sheet/PFM, including when
   dispatch is disabled after selection. Unmapped legacy accounts keep their path.
2. Implemented `lib/scheduling/create.ts`: ready mapped posts are stamped
   `SWELLO_PENDING` in creation's transaction after its existing debit; the
   authorizer reconciles that net without a second charge. Draft/held rows are
   unchanged. The schema already permits this string. The authorizer clears only
   its own pending marker inside the locked transaction before using existing
   credit helpers, then atomically commits SWELLO and the complete intent group.
   Failure restores pending; other connections never observe an unowned gap.
   Direct creator POST returns a truthful schedule warning for Swello outcomes.
3. `lib/messaging/index.ts` and post PATCH release/reschedule: select the same
   persisted transport before their legacy claim transactions. The current
   source requires `SCHEDULED` and scheduled targets, so a separate atomic
   approval-to-ready transition is needed; do not call authorization from inside
   an existing Post-first transaction and invert lock order.
4. `worker/index.ts`: register a bounded recovery owner for committed INTENTs.
   It must resume only untouched immutable operations through the existing
   dispatcher, never mint replacement references or URLs. ATTEMPTING/UNKNOWN
   need reconciliation, not resubmission. Process each target independently.
5. Creator UI: show pending confirmation, typed unsupported/refusal reasons,
   partial results and eventual per-target returned jittered times. Neither
   `RECEIPT_PENDING` nor a local debit means published. A disabled result is not
   permission to switch an already Swello-owned post back to a legacy rail.

Pending selection deliberately refuses current legacy schedule/media/delete
actions with the existing provider-owned 409. Planner metadata remains editable.
Before activation, implement local cancellation/release for zero-attempt pending
selection and repair/status UI, plus bounded pending/untouched-sibling recovery.
Do not enable a rollout that would leave blocked selected posts without that
operational recovery path. Approval and post-PATCH release paths still require
the coordinated selector/transition work in item 3.

Transport crossover audit: mapping import creates a new ConnectedAccount and
mapping atomically, refusing occupied legacy slots; it does not retrofit an
existing target account. Even concurrent selection is serialized against legacy
claims: a committed publishJobId/handoff refuses selection; a committed pending
transport refuses the legacy NULL-only claim. Binding does not retroactively
migrate an already handed-off legacy post. Creation selection follows its
existing debit; it does not acquire User or Campaign locks after the Post lock.

`afterEnqueue` has no production caller (only scheduling tests pass it). The
Swello branch deliberately skips legacy queue/VA reminders and Sheet effects;
there is no current callback notification/event to preserve. Future callers must
place transport-neutral effects outside legacy enqueue callbacks.

## External evidence still needed

The recovered September 7 scheduling v1 reference confirms the schedule shape,
two-hour lock, independent-content-ID strategy, cancellation arrays and status
vocabulary. The newer Answers artifact is sign-in gated. Exact current mapping,
capabilities, idempotency replay/force, unknown-outcome reference lookup, PATCH
success and changed-post checkpoint evidence still needs reconciliation with
that newer contract. No pilot or cutover flag should be enabled yet.
