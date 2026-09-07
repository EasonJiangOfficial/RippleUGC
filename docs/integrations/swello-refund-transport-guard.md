# Swello refund ownership guard

This is a local implementation prerequisite for Swello activation. It does not enable dispatch, change a live publishing rail, or prove provider cancellation.

`refundCreditsInTx` acquires the existing CreditAccount advisory lock before reading a refund receipt or computing the per-reference refundable bound. This fixes distinct concurrent refund keys reading the same remainder before the ledger writer serializes them.

An exact existing refund receipt still returns its original acknowledgement, including after transport changes or account freezing. A changed receipt payload retains the existing idempotency error. New `SCHEDULED_POST` refunds read the post's owner and `publishTransport` under the credit lock. A different owner throws `ScheduledPostRefundRefusal` with `OWNER_MISMATCH`; any non-null transport throws it with `TRANSPORT_OWNED`. Exceptions allow caller-owned transactions to roll back preceding state changes. Deleted legacy posts preserve their existing reference-bound refund behavior; authorized Swello operations restrict deletion through their post foreign key.

## Lock and isolation contract

Current refund callers use PostgreSQL READ COMMITTED. Authorization locks Post then CreditAccount, reconciles net funding, and writes SWELLO while retaining the credit lock. Refund reads Post without taking a Post row lock: there is no new credit-to-Post row-lock inversion. If refund wins the credit lock, authorization later observes the refund and restores required net funding. If authorization commits first, refund's fresh read observes SWELLO and refuses, even for already-paid authorization that changes no CreditAccount version.

This proof does not cover a future caller that establishes a REPEATABLE READ snapshot before waiting for the credit lock. Such a caller must be reviewed before adoption. A generic legacy refund is not an authorized Swello cancellation refund. Verified cancellation/refund support needs its own proof contract. Separate legacy publishing/state-change barriers remain necessary; this guard only fences the central money path.

## Verification

- Original source: real PostgreSQL regression produced six failures and two passes. Two distinct refund keys both succeeded against one charge.
- Fixed source: eleven real PostgreSQL tests pass. Cases include both lock orders, actual already-paid authorization with unchanged account version, exact historical replay, changed payload, foreign owner, unknown transport, missing legacy post, frozen account, and transactional state rollback.
- Existing credit, scheduling, and review-link unit suites: 59 files, 1,042 tests pass. Credit test fake now models explicit post ownership/transport rather than omitting the delegate.
- TypeScript `tsc --noEmit`: exit 0 (8GiB heap; default heap first exhausted memory).
- Dedicated local QA lane: `swellorefundtest`; no production reads, writes, provider calls, or full-suite execution.

The integration test uses synthetic storage signing and real local PostgreSQL. It does not send a Swello request. Apply `20260907203000_swello_schedule_authorization` before deploying code that reads `ScheduledPost.publishTransport`; this change adds no migration of its own.
