# Swello ownership fences on legacy publishing

Local implementation on base `17a78d772`; deployment is not established by this document. Swello dispatch remains disabled. This slice adds no API producer, worker dispatcher, schema change, credential, provider request, or production write.

## Stored ownership

Only `ScheduledPost.publishTransport === null` may use the legacy queues and Sheet. `SWELLO`, unknown non-null values, empty strings and incomplete runtime projections fail closed. The rollout flag is not an ownership switch.

- `lib/scheduling/destination.ts`: shared scan fragment requires both null handoff and null transport. The pre-creation destination resolver is unchanged.
- `lib/scheduling/enqueue.ts`: fresh ownership check before destination/charge; null-only job and Sheet marker CAS before delivery. A lost transport CAS cannot enqueue, append, send a reminder or invoke a success callback. Present or unreadable ownership refuses compensation; a fresh, exact null database result proving deletion preserves the existing missing-post refund contract. No new debit occurs for an already-deleted post.
- `worker/index.ts`: fresh ownership before **both** normal and `retryTargetId` jobs; parent `SCHEDULED/PUBLISHING` claim and direct target claim retain the null predicate.
- `lib/posts/retry-publish.ts`: strict initial refusal; parent lock precedes the target's null-only retry claim.
- `lib/posts/recover-scheduled.ts`: recovery job CAS independently enforces null, even if called with a stale row outside the scan.
- `lib/posting/publish-recovery.ts`: scans exclude non-legacy posts, direct PFM polling checks fresh ownership, and every target settlement CAS rechecks the parent transport. A GET already in flight may finish; its answer cannot settle a newly owned post.
- `lib/sheets/handoff-writer.ts`: explicit projected transport plus a known persisted Sheet marker are required before append, content sync or retraction. The durable marker prevents authorized takeover between the read and Google mutation. Confirmation CAS also requires null transport.
- `lib/sheets/handoff-recovery.ts`: pending, stranded and archived candidates are scoped to null transport.
- `lib/sheets/handoff-writeback.ts`: null-only scans and fresh ownership checks; parent lock plus re-read before target settlement. Tracking queries and terminal marker CAS stay on legacy posts.

No HTTP runs under the added database transaction. Existing legacy ownership markers and publishing state exclude source authorization under its Post lock. Arbitrary administrative database edits that bypass that protocol are not an ownership handover API.

## Financial and API dependencies

The entry read alone is not an atomic financial fence. Authorization can win while the legacy promotion charge waits. The separately reviewed SCHEDULED_POST debit/refund guards serialize on the same credit-account lock and distinguish an exact existing receipt from a new charge. Those changes must be integrated with this slice before activation.

This is a runtime guard slice, not a complete route cutover. API producer/mutation guards, action-specific cancellation/reconciliation, immutable signed-video capability lifetime and current provider-contract verification remain separate activation requirements. No pre-existing job or Sheet row is migrated or deleted here.

## Verification

- Actual worker entrance regression: original source **6 failed, 1 passed**; fixed source **7 passed**. The test executes the processor entrance without starting cron or BullMQ, including stale matching-job and `retryTargetId` branches. It does not boot a real worker.
- Focused scheduling, Sheet, retry, recovery and worker tests: **700 passed / 31 files**. Updated legacy fixtures explicitly carry `publishTransport:null`; no undefined-to-null compatibility fallback was added to runtime code.
- Final deleted-post/refund follow-up: **68 passed / 4 files**, including four new tests for confirmed absence, lost-claim deletion and unreadable/invalid ownership. Independent reviewer reran 27 enqueue tests and cleared the final delta.
- Adjacent retry/cap/account-binding/maintenance callers: **121 passed / 6 files** after updating the legacy retry projection and making the maintenance source test stop at its actual closing brace instead of inspecting the next 400 bytes.
- TypeScript: **exit 0** with the generated client from this branch.
- Actual PostgreSQL proof: **11 passed**, unique fixtures in the guarded `swelloatomictest` lane, no schema changes and fixtures removed. Tests use real claim SQL with queue, financial and provider effects mocked. They prove stored unknown/Swello refusal, changes before both enqueue claims, all three delayed provider outcomes, durable legacy markers before delivery, and compensation after a confirmed deletion before claim. They do not call a live provider or prove the complete authorization service, whose separate integration suite owns that contract.
- The unchanged `handoff-video-link.test.ts` has two environment-specific assertions incompatible with the sealed lane's pinned HTTP localhost origin (HTTPS/default-origin expectations). It was not part of the 700-test focused receipt. Three unchanged `publish-kill-switch.test.ts` cases also conflict with the sealed runner's fixed real-publish environment; they are outside the 121 adjacent-test receipt. Neither production helper was changed. The writer's own link test now stubs only the pure app-origin helper to an HTTPS test origin, without changing the QA preload or transport.

Private local logs: `/private/tmp/ripple-legacy-fences-worker-before-complete.log`, `/private/tmp/ripple-legacy-fences-expanded3.log`, `/private/tmp/ripple-legacy-fences-real-db-final.log`. They contain synthetic fixture data only. Release integration owns the full gate and deployment proof.
