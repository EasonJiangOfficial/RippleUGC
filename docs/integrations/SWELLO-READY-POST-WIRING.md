# Ready-post coordinator: integration boundary

`submitReadySwelloPost` composes the existing atomic authorizer with the existing
one-attempt dispatcher. It remains unmounted and default-off. This is a building
block, not a live cutover. Current scope is plain Instagram; unsupported account
types, comments, covers and settings return an explicit blocked reason.

## Credit semantics, stated precisely

The authorizer commits the existing debit together with every target intent and
transport ownership before the first HTTP call. Provider acceptance is separate.
Unknown outcomes stay charged and pending, without blind refunds or re-POSTs.
This preserves the existing local ledger policy; it is NOT a claim that credits
are debited only after provider acceptance. The recovered scheduling reference
says billing stays on Ripple's existing side. Do not silently change ledger
timing based on an earlier agent's inferred requirement.

## Actual caller changes still required before mounting

1. `lib/scheduling/enqueue.ts`: choose transport before calling any legacy
   charge or `handOffToExternalSheet`. A selected Swello route calls this
   coordinator, returns an explicit Swello result, and must never catch it by
   falling back to Sheet/PFM. Extend the existing destination result union and
   audit callers in creator POST, Drive batch import, and worker Drive dispatch.
2. `lib/scheduling/create.ts` and `app/api/posts/route.ts`: avoid the legacy
   creation debit when Swello is selected. Persist approved ready source first;
   call the coordinator outside a post-locked transaction. Preserve the existing
   refusal semantics for unapproved/raw footage and unmet trial/plan gates.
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

## External evidence still needed

The recovered September 7 scheduling v1 reference confirms the schedule shape,
two-hour lock, independent-content-ID strategy, cancellation arrays and status
vocabulary. The newer Answers artifact is sign-in gated. Exact current mapping,
capabilities, idempotency replay/force, unknown-outcome reference lookup, PATCH
success and changed-post checkpoint evidence still needs reconciliation with
that newer contract. No pilot or cutover flag should be enabled yet.
