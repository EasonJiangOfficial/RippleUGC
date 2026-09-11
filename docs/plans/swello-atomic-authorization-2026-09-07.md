# Atomic Swello schedule preparation

This is a local, default-off foundation. No route, cron, worker, approval handler,
or editor release invokes it. Applying its additive migration or setting the
dispatch gate does not complete the Swello cutover. (That gate is the admin
kill switch `SiteSettings.swelloEnabled` since 2026-09-11; it was the
`SWELLO_SCHEDULE_DISPATCH_ENABLED` env flag when this was written.) Existing normal Post for Me
and premium Sheet callers remain unchanged.

`authorizeSwelloSchedule({ userId, scheduledPostId, revision, transport: 'SWELLO' })`
accepts server-resolved identity, not an arbitrary media URL or provider body.
The eventual caller must authenticate/authorize the actor and choose the
transport before entering any legacy transaction. The helper owns its whole
transaction; it must never be called inside a Post-locked or credit-locked one.

## Transaction and replay contract

1. Require explicit dispatch configuration. Read the owned video's storage
   identity and sign it through the existing storage signer outside locks.
   The signature lasts one hour for immediate provider ingestion. It is not
   intended to remain valid until the scheduled publication time.
2. Lock User → Campaign → ScheduledPost → targets/edit requests/video/mappings,
   following the existing source snapshot and journal lock order. Re-read final
   video, editing/approval, effective plan, ownership and verified mapping.
   Compare exact video ID, storage path, size and MIME with the signed source.
3. Only the current Instagram payload is supported. Reject Facebook and other
   platform settings instead of dropping them. Build the caption from the
   locked campaign defaults using `buildFinalCaption`. Validate every wire
   payload through the same pure validator as the HTTP client, before charging.
   Require a nonblank caption, HTTPS media, at most 512 MiB, 2-hour–120-day lead,
   and more than 60 seconds of remaining ingestion URL life.
4. Lock the existing CreditAccount advisory key before reading the reference's
   debit/refund totals. A zero net uses the canonical initial or cumulative
   refund-aware attempt key; a positive partial net uses the existing priced
   reconciliation. Require the exact final per-target net. No edit charge is
   repeated and no credit account or grant is minted here.
5. Atomically persist `publishTransport = 'SWELLO'`, every target's INTENT, and
   the identical complete-group authorization stamp on every operation. The
   stamp includes the final post timestamp after the transport update, source
   digest, operation IDs and request hashes, reference-specific funding, and
   media identity/expiry. An exception rolls back all three kinds of writes.
6. A retry returns only the original complete untouched INTENT set, original
   media URL and original identity. Changed source/funding, malformed stamps,
   incomplete sets, expired media or any attempted/unknown operation refuse.
   No path blindly retries the provider, refunds an uncertain attempt, changes
   publication/earnings state, or falls back to a different transport.

Legacy Post→credit transactions do not acquire User/Campaign row locks. The
real-DB regression holds their Post lock while this helper waits, then performs
the existing retarget/refund operations. Standalone credit and mapping import
concurrency are also exercised. The integrated central refund guard refuses a
new legacy refund once Swello owns the post. An administrative ledger repair
or corruption could still invalidate a previously prepared stamp: the
dispatcher MUST recheck fresh funding under the same locks immediately before
claiming a lease. A saved stamp alone is never current authority.

## Claim enforcement and remaining integration barriers

`claimAuthorizedSwelloSchedule` now implements the transaction-level claim:
lock current source, the whole operation group and credit reference; parse the
stamp; compare exact request hash map, complete membership, current source and
funding; check media expiry/lead; then acquire the existing operation lease in
that transaction. It rebuilds time-sensitive source gates after lock waits.
The dispatcher uses this claim and refuses generic unstamped journal INTENTs.
Provider HTTP remains outside all database transactions. The low-level
`claimSwelloOperationInTx` exists for composition; the old standalone journal
wrapper remains compatible but is not the transport's dispatch entry point.

An already authorized sibling target may be ATTEMPTING, UNKNOWN,
RECEIPT_PENDING or RECEIPT_CONFIRMED without blocking a different unattempted
target. This does not imply batch success, refund authority or permission to
resend the attempted target. The current operation only receives its first
lease once; an expired lease becomes UNKNOWN. The dispatcher rechecks media
life and lead time immediately before HTTP as well, without refreshing the
immutable URL. A consumed window produces no HTTP and stays uncertain after
the already committed lease.

Before any live producer is wired, these existing paths must consume the
persisted transport and fail closed for nonlegacy rows even if the rollout flag
later turns off. A projection missing `publishTransport` must fail closed too.

| Barrier | Required integration |
| --- | --- |
| `lib/scheduling/enqueue.ts`, `destination.ts` | Select transport before legacy charge, refund-on-enqueue-error or queue/Sheet branches. |
| `lib/sheets/handoff-writer.ts`, `handoff-recovery.ts` | Reject Swello before Google calls; exclude it from claims and recovery scans. |
| `worker/index.ts`, `lib/posting/publish-recovery.ts` | Reject Swello in legacy publish claims and retry/recovery scans; include Drive finalization. |
| `app/api/posts/route.ts`, `lib/scheduling/create.ts` | Choose producer before legacy creation charge; never charge both producers. |
| `lib/messaging/index.ts` | Branch brand approval before opening its legacy Post-locked transaction. |
| `app/api/posts/[id]/route.ts` | Cover promotion, retarget, editor release, manual reschedule, cancel and delete. Retarget/cancel of uncertain remote operations needs its own verified protocol. |
| `lib/posts/cap-retry-sweep.ts` | Required when adding the currently unsupported TikTok transport. |

Exact next-patch entry points at base `242d1e3c4`:

- `lib/scheduling/enqueue.ts`: `enqueueScheduledPublish`,
  `handOffToExternalSheet`; `destination.ts`: `resolvePublishDestination` and
  its handoff/queue write shapes.
- `lib/scheduling/hooks.ts`: `refundUnplaceableScheduledPost`,
  `reconcilePremiumPostCharge`, `recordScheduledPostsCreated`, and
  `recordScheduledPostPublishable`. The first two must not refund or retarget
  an owned Swello operation merely because `publishHandoff` is null. The
  atomic producer's own reconciliation needs an explicit internal authorized
  path, never a caller-controlled transport bypass.
- `lib/scheduling/create.ts`: `createScheduledPostRow` and
  `createScheduledPostRows`; `app/api/posts/route.ts`: `POST` creation/enqueue.
- `lib/messaging/index.ts`: `handleApprovalDecision`; approval callbacks and
  public review decisions converge here.
- `app/api/posts/[id]/route.ts`: `patchHandler` promotion transaction, retarget
  transaction, editor release, reschedule/rail transition; `settlePromotionCharge`
  compensation; DELETE's Post-lock/CANCELLED claim and subsequent reconciliation
  and media removal. Their current reconciliation calls are at 4150, 5571 and
  6237. Final guards must be inside the claim transactions, not only a stale
  initial request read.
- `lib/review-link/cancel.ts`: `cancelLinkApproval`, both initial projection and
  atomic reclaim/refund. It currently refuses a missing publish job, but that
  incidental predicate is not a durable Swello ownership barrier.
- `app/api/tutorial/cleanup/route.ts`: `POST` cleanup/refund and asset removal.
  Its tutorial scope must not permit refunding/deleting a claimed Swello source.
- `lib/credits/refund.ts`: `refundCredits`/`refundCreditsInTx` are the shared
  credit-account serialization boundary for SCHEDULED_POST references. The
  integrated guard now takes the credit lock before refund bounds and checks
  persisted ownership before a new refund, while allowing exact old receipts
  to replay. It does not acquire User/Campaign/Post locks after the credit lock.
  `lib/editor/requests.ts` refunds an editing reference, not this posting debit.
- `lib/sheets/handoff-writer.ts`: `writeScheduledPostToHandoffSheet`,
  `appendScheduledPostRow`, `readPostForHandoff`, `confirmHandoffSheetRow`,
  `syncHandoffSheetRowContent`, `retractHandoffSheetRowsForPost`.
- `lib/sheets/handoff-recovery.ts`: `recoverPendingSheetHandoffs`,
  `strandedWhereAt`, `retractArchivedCampaignHandoffs`; reject unknown transport
  in both scan predicates and final write/claim guards.
- `lib/sheets/handoff-writeback.ts`: `syncStaffPublishedHandoffs` and
  `settleOneStaffPublishedPost`; prevent an old Sheet row from reconciling a
  Swello-owned post into publication or earnings state.
- `worker/index.ts`: the `publish-post` Worker handler and final publish claim,
  plus Drive finalization's `enqueueScheduledPublish` call. Check the persisted
  transport before PFM or direct platform publication regardless of job ID.
- `lib/posts/recover-scheduled.ts`: `reEnqueueScheduledPublish` and
  `recoverOverdueScheduledPosts`, including final CAS; this is an additional
  BullMQ entry point separate from normal enqueue.
- `lib/posting/publish-recovery.ts`:
  `findStuckPublishingTargetsWithProviderId`, `recoverStuckPublishingTarget`,
  `recoverStuckPublishingTargetsWithoutProviderId`, and
  `recoverScheduledTargetsUnderSettledParent`.
- `lib/posts/edit-gate-sweep.ts`: `buildEditGateSweepWhere` and
  `sweepEditGateHeldPosts`; `lib/posts/cap-retry-sweep.ts`:
  `recoverCapDeferredTargets`. Keep source-changing recovery away from an
  already owned immutable operation.

The remaining caller/source barriers are activation blockers, including the
interval **after** a dispatcher claim commits and **before** its provider
response arrives. The central refund guard now protects that refund interval;
it does not prevent an unrelated legacy caller from changing the post, targets,
media or publishing rail. Do not expose the producer until those competing
mutations recognize durable Swello ownership.

Do not use `/api/posts/handoff-video`: that capability explicitly requires the
legacy Sheet handoff marker. Do not refresh a signed URL under an immutable
remote retry identity, infer payment from `net > 0`, or treat a receipt as a
published post. Mapping write formats and unsupported platform settings remain
outside this slice.

## Local verification

Dedicated guarded PostgreSQL lane: `ripplev2_qa_swelloatomictest`, loopback 5434,
synthetic identities only. The unchanged QA preload is active. The committed
migration chain applied locally (157 migrations, including the new nullable
columns). No production migration, provider request, post, message or financial
write was performed.

Focused integration command from this worktree:

```sh
QA_LANE=swelloatomictest QA_PORT=3157 QA_STUB_PORT=4157 \
  scripts/qa/infra/qa.sh vitest --config vitest.integration.config.ts \
  integration/swello-authorization.integration.test.ts
```

The 26-case run passed with exit 0. It covers concurrent complete-set creation,
mid-set rollback, credit/refund lineage, legacy lock ordering, mapping import,
source changes, unsupported rails, malformed/body-corrupted authorization,
expiry and disabled/frozen/halted/insufficient-credit refusal. The signer is a
synthetic test double; this proves binding and transaction behavior, not live
storage or provider ingestion. Full-suite verification and production delivery
remain with the release owner.

Independent review reran the same 26 real-DB cases with exit 0 and found no new
producer blocker within this disabled scope. The transport/client unit subset
passed 45 tests; the generated Prisma client and TypeScript check passed. An
aggregate local readback found 157 applied migrations, zero unresolved, and
zero remaining synthetic actors from this test file.

The authorized-claim follow-up first reproduced five real-DB failures: generic
unstamped intents and changed source/funding/plan/expired-media still dispatched.
After the claim was added, the combined producer/claim and unchanged journal
files passed 112 tests with exit 0; the focused dispatcher/client/transport
subset passed 70 tests, and TypeScript passed. The dispatcher tests use actual
database transactions with a synthetic HTTP function. Two competing dispatcher
invocations result in one POST; a separate DB connection acquires Post and
credit locks while that HTTP function is in flight, proving the send is outside
the claim transaction. These are not deployed BullMQ worker or live Swello
ingestion tests.

After integrating the central refund barrier, the previous successful-refund
fixture now asserts the legacy refund is refused, funding remains intact and
the original authorization replays. The corrupted-funding claim case uses an
explicit isolated administrative ledger fixture; it does not claim the guarded
legacy refund path escaped the barrier. Concurrent authorization/refund either
commits the refund first and re-funds the new attempt, or refuses the new refund
after transport ownership; neither outcome leaves a free authorized operation.
The combined producer/claim, journal and refund-guard files passed 123 real-DB
tests with exit 0 on the isolated lane after those expectations were updated.
