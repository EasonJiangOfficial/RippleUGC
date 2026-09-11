# Swello cutover plan — September 7, 2026

Status: approved by owner to plan and execute; implementation started, NOT cut over.
Base: production 3f3b3a7c551a47979c5619c911bc348ef4f91164. Isolated branch feat/swello-api-cutover.

## Required outcome

Replace boosted publishing's Google Sheets handoff with Swello scheduling and results. After the creator's call, Benson connects accounts in Swello; Ripple imports them onto the explicitly identified creator and boosted campaign automatically. Normal Post for Me accounts retain their existing connection and publishing paths. A successful paid submission must have one existing-policy credit debit and a durable, independently readable partner submission. Never report partner receipt from a local database write alone.

The partner reports twelve gaps resolved and zero pending sheet jobs. These are supplied claims, not live checks. The subsequently pasted scheduling and Posts documents still describe older behavior; apply the partner's newer summary where explicit, but do not invent omitted wire formats.

## Execution order

1. Contract and authenticated read checks
   - Read actual mapping/capabilities/change-feed and mutation response schemas. Confirm 30-day Idempotency-Key replay/conflict behavior, including force-confirmation requests and expired keys.
   - Configure the existing Swello key server-side in the verified web and Scheduler environments; no token in browser bundles, per-account OAuth fields, logs or handoffs.
   - Bounded GET creators/capabilities/posts/usage checks; record schema and aggregate proof without personal data. No live post created during discovery.
2. Account connection
   - Keep token-less PARTNER ConnectedAccount rows. Preserve the 590 normal Post for Me accounts seen in the diagnostic read.
   - Persist stable Swello creator/account IDs and a verified Ripple creator/campaign mapping. A name or handle is not proof of identity. Establish the campaign association during the call/boost setup; subsequent remote connections import automatically.
   - Use the existing boosted-account attach permission and Serializable ownership/slot guards. Do not wipe providerAccountId on admin reattach.
   - Refresh mapped accounts and availability on a bounded schedule. Never move ownership/campaign, revive a locally disconnected account, or infer deletion from an incomplete page. Unassigned/conflicting mappings stay pending.
   - Store schedulable/reason separately from OAuth expiry. Show connection pending until Benson links the remote account; then expose it automatically in Ripple.
   - facebook_linked is a crosspost capability, not a standalone Facebook account ID. Do not invent Facebook target identity from it.
3. Durable submission and credit boundary
   - Add an additive submission/target operation record: local post and target IDs, immutable request revision/body hash, stable client reference/idempotency key, remote content/post IDs, requested and actual times, remote state, last error and confirmed-at time.
   - Retain existing credit rates and policy. Prefer the existing DEBIT engine atomically with a durable outbox intent, using one stable ledger key. Insufficient credits create no intent and no remote request. A local intent is pending delivery, not proof of partner receipt. Unknown outcomes stay pending and charged until reconciled; compensate a confirmed refusal once through the existing refund engine.
   - Call Swello outside a database transaction. Persist remote receipt, then verify by exact reference/ID. Recovery can find a remote success after a crash before local receipt persistence.
   - Never rotate a key on timeout, blindly re-POST after expiry, or refund an unknown outcome. Reconcile first. Definitive rejection releases/refunds once according to the existing ledger policy. User UI distinguishes pending confirmation, accepted and refused.
   - Respect existing approval/editor-final/plan/boosted-rail gates; no raw or unapproved footage goes to Swello.
4. Scheduling, mutations and UI
   - Replace handoff calls in lib/scheduling/enqueue.ts, lib/messaging/index.ts and app/api/posts/[id]/route.ts through one shared partner service.
   - Build supported settings from capabilities; refuse unsupported creator-selected settings visibly rather than silently dropping them.
   - Persist/show per-account returned jittered time. Lead and lock use instants and America/New_York boundaries, including DST and midnight. Honor 2-hour minimum/lock and 120-day maximum.
   - PATCH caption/time/title/sound using confirmed schemas. Because changes apply to content_id, use independent submissions where Ripple requires independent account mutation.
   - Video/account replacement: confirmed cancellation before replacement; partial cancellation preserves unchanged live/locked targets and corresponding charges. No local cancellation/refund on an unknown remote result.
   - Archive/delete/disconnect paths also reconcile outstanding partner work before destroying local identity/media or refunding it.
5. Results and recovery
   - Poll status=all with updated_since and full pagination, bounded quota/backoff. Checkpoint only after committed page processing; overlap timestamp boundaries and upsert by stable IDs.
   - Verify remote account/content/reference ownership before matching a target. Save per-platform URL/status/metrics; preserve null as unknown.
   - Only remote-confirmed terminal failure can release a job for resubmission. Late alone is not failed.
   - Facebook remains unconfirmed until independently confirmed posted. Never infer its URL, earnings or successful publication from Instagram success.
   - Preserve earnings freeze, snapshots, exactly-once notifications and existing histories. Keep platform-post identity separate from Swello IDs to prevent duplicate metric rows.
6. Extensive verification
   - Strict HTTP parsing: malformed 2xx, 401/403, 409 warning confirmation, 423 locks, 429 Retry-After, 503 and transport timeouts. No leaked credentials or uncontrolled redirects.
   - Real disposable PostgreSQL: concurrent submits yield one debit/operation; insufficient balance yields none; provider success/local persistence failure recovers one receipt; definite refusal refunds once; unknown outcome remains pending; transfer/downgrade/archive races reject stale writes.
   - Account fixtures: newly linked remote account imports once, rename preserves identity, mapping conflict cannot steal an account, missing/unschedulable account is not an OAuth disconnect, normal and partner rails coexist.
   - Mutation tests: partial cancellation, posted/locked targets, replacement crash/retry, request hash changes, expired idempotency keys, cross-platform independence.
   - Sync tests: multiple pages, repeated cursor, same-timestamp changes, old metrics updated, restart mid-page, unknown Facebook, null/zero metrics and no duplicate earnings/notifications.
   - Desktop/mobile UI: pending/confirmed/rejected connection and submission states, exact credit CTA/balance, warnings, locks, partial failures and unavailable settings.
   - Existing focused regressions and one serialized mandatory full repository gate; exact exit codes. Independent review before release.
7. Production cutover
   - Recheck sheet backlog and local pending handoffs at the actual cutover, not the partner's earlier zero count. No double-writing.
   - Deploy additive schema and code with the new route inactive; verify exact web/worker versions and configuration.
   - Exercise a verified mapped pilot: actual credit ledger delta, POST response and GET readback of the same content/post/reference. Live publishing is externally visible: use an agreed future pilot and confirm cancellation before its lock if this is only a test; do not fabricate a creator or campaign silently.
   - Switch boosted delivery to Swello; disable sheet append, recovery and writeback paths together. Retain historical sheet records for audit. Record the actual cutover timestamp in America/New_York for the owner to send Benson; no partner message sent without authorization.
   - Read back web/worker behavior, mapping sync, queued submission, ledger invariant and results polling. Only then report live.
   - Rollback stops new dispatch while reconciling accepted/unknown Swello submissions. Never automatically replay accepted work to Sheets or Post for Me.

## Current evidence and blockers

- Root CodeGraph is on an older checkout; the isolated main-based tree was explicitly reported unindexed. No indexing performed.
- Read-only account audit at 2026-09-07 07:50:15 UTC: 0 active PARTNER accounts, 0 active BOOSTED campaigns, 590 active Post for Me accounts. There is no existing active boosted pilot to use without an explicit valid mapping/campaign.
- Updated scheduling artifact opened in a browser as Page not found. Pasted older contracts are available; newer exact mapping, capabilities, idempotency force/replay and change-feed schemas remain missing. Owner was asked for the Answers document.
- No Swello/partner-analytics key found among local and fresh Scheduler environment variable names inspected. Owner was asked for the secret location, not the value.
- No Swello API submission, account mapping write, production migration or cutover has happened.

## Implementation status

- Root: audited Sheet scheduling/mutation/recovery coupling; this execution and test plan.
- Agent: typed HTTP client, strict parsing and bounded error/retry behavior for confirmed endpoints. Mapping write intentionally waits for actual schema.
- Remaining: database operation/mapping integration, account auto-import, scheduling and mutation wiring, worker status sync, UI, real-database and browser proof, full gate, pilot and cutover.


## Resumed implementation — September 7 after production release

Owner explicitly resumed this lane after PR1615 deployed. Foundation client
75f1175f8 is integrated locally as 2772f1194 on the production baseline.

Implemented locally, disabled by default:
- Additive `20260907152000_swello_account_mappings` migration: two mapping
  tables, stable unique remote IDs, explicit verified creator/campaign/admin
  identity, foreign keys, and account tombstones surviving local deletion.
- Admin POST `/api/admin/campaigns/[id]/swello-mapping`, guarded by the existing
  `boosted-accounts.attach` grant. Caller supplies explicit Ripple creator ID
  and Swello creator ID; names and handles never identify an owner.
- `syncVerifiedSwelloAccounts` uses Serializable writes and rechecks mapping,
  campaign ownership, archival and creator capability. Partner slots are
  separate from normal OAuth slots. Repeat/rename updates the same connection;
  local detach/delete never silently reconnects. Remote schedulability is stored
  separately from OAuth expiry. Facebook crosspost flags never mint FB accounts.
- `runSwelloAccountSync` is inert unless the admin kill switch
  (`SiteSettings.swelloEnabled`) is ON and `SWELLO_API_KEY` exists. It is
  intentionally not mounted in worker/index yet.
  **Superseded 2026-09-11:** the gate was `SWELLO_ACCOUNT_SYNC_ENABLED`, one of
  five Swello env toggles now replaced by the single admin switch (seeded OFF).
  That switch is no longer account-import-only — it is the whole integration,
  publishing included, which is the point: five independent flags is what let a
  box be half-live.
- Oldest `lastSyncedAt` mappings rotate through bounded batches of 50, including
  missing remote creators, to avoid starving new connections behind existing
  mappings. Oversized (>100 accounts per creator) snapshots are skipped.

Verification so far: 52 focused client/mapping/admin-route tests passed; five
real-Postgres tests passed on a new disposable `ripple_swello_test` database on
owned localhost port5435 (concurrent sync, normal-rail coexistence, rename and
local disconnect/delete, ownership/archive guards, transaction rollback).
No production migration, account import, post, cancellation or message occurred.

External blockers measured this run:
- Unauthenticated GET `/v1/creators` and `/v1/capabilities` both return HTTP401.
- Fresh Scheduler variable-name read has no Swello/partner key. Inspected local
  env files have no matching key names. The owner was asked for its configured
  location, not for the secret value in chat.
- Latest mapping/capabilities, exact reference lookup and PATCH success schemas
  remain unavailable. Public API root did not provide browseable documentation.
  Existing client schemas come from the previously supplied contract and are
  not evidence that its newer contract is deployed.

Still incomplete: authenticated schema/readback verification; an admin UI for
explicit mapping; mounting automatic import worker; durable submission and
atomic debit/outbox integration; schedule/edit/
cancel/status reconciliation; Sheets cutover and old backlog check; browser
proof for those new states; required full gate; approved mapped pilot and exact
production cutover. No claim of a live Swello integration is supported yet.

## Readiness recheck — September 7, 10:24 UTC

Fresh production Vercel (110 variable names), Scheduler and Inspiration variable-name reads still contain no Swello/partner API key. Root local environment also has no matching name. Three bounded unauthenticated GETs to `/v1/capabilities`, `/v1/creators` and `/v1/posts?limit=1&status=all` each returned HTTP 401 JSON. Authenticated schemas remain unverified; no publishing or configuration mutation occurred.

`scripts/check-swello-readiness.ts` is a read-only probe for an approved server environment supplying `SWELLO_API_KEY`: at most three GETs, ten-second request timeout, no retries or mutation, aggregate-only output, stop on authentication refusal. Missing key exits 2 before any request. Successful reads deliberately do not claim cutover readiness. The key must be installed server-side or its existing configured location identified; do not paste its value into chat or this document.

## Durable journal continuation — September 7, after PR1623

Base forward-merged to `5a83fe494d8f763a2b972a228aec4319b9d67ebe`.
Migration `20260907170000_swello_operation_journal` is additive and LOCAL ONLY.
No transport caller, cron, credit mutation, or active Sheets source is changed.

`lib/swello/operation-journal.ts` now persists one immutable request per local
post/account/action/revision. The request hash uses canonical JSON, with random
stable client-reference/idempotency identifiers retained across retries. An
account-target advisory lock plus unique index serializes concurrent intents.
Fresh ownership rows are locked through commit; disconnected/revoked/normal-rail
accounts and archived or transferred campaigns cannot obtain a dispatch lease.
A lease is acquired only once. A crash/timeout is UNKNOWN, even if the process
may have died before sending; expiry cannot mint a second lease or rotate a key.
At exactly 30 elapsed days, recovery is marked outside the replay window.

A 2xx receipt remains RECEIPT_PENDING. Only an independent lookup matching the
stored client reference, remote account, content and post IDs can mark a schedule
RECEIPT_CONFIRMED. This state means acceptance only: it does not publish a local
PlatformPost, credit the creator, or assert Facebook posting/earnings. Evidence
can be retained after local archival without reviving the account. A confirmed
schedule blocks a second schedule revision; replacement must await a separately
verified cancellation workflow. PATCH/CANCEL intents bind to the existing
accepted remote target, but their unknown provider readback semantics deliberately
cannot be marked confirmed by the schedule-confirmation function. No provider
parser currently manufactures the internal independent-lookup proof.

### Credit boundary: corrected attribution and the simplest safe path

The visible owner instruction is to make sure credits are taken out and the post
actually gets added to the partner system, including working changes/retries.
The prior plan and delegated task interpreted this as debit ONLY after independent
remote confirmation. That stricter timing is not supported by a direct owner
quote in the available context and must not be treated as an owner ruling.

Prefer atomic local DEBIT + durable outbox intent, reusing the existing debit and
refund engine. Dispatch begins only after that transaction commits. A local
intent is not a remote success: expose pending confirmation until an exact remote
receipt is reconciled. Retried local intent cannot debit twice. Confirmed refusal
is compensated once; timeout/unknown commit stays pending and charged until
reconciled, never blindly refunded or replayed. A crash after remote success is
recovered by the same stored reference/key, without a new charge or submission.

This needs no new reservation layer. It avoids changing every unrelated spend or
expiry path. Ledger integration remains deferred for root review, alongside the
actual provider contracts and cutover. The inert journal adds no credit behavior.

### Missing contracts and remaining implementation

The newer 13-answer summary is authoritative about 30-day idempotency,
client_reference, updated_since, mapping/capabilities, and unconfirmed Facebook.
There is still no newer wire-schema file or authenticated example in this
checkpoint. Required before dispatch: exact mapping POST and echoed fields;
capability schema; exact-reference GET matching/empty/ambiguous behavior; force
warning/key-conflict replay; PATCH and partial-cancellation readback; changed-post
pagination/checkpoint semantics. Do not infer these shapes from older docs.

Admin mapping UI, automatic import cron registration, preservation of mapped
providerAccountId on ordinary admin reattach, shared credit integration, posting
and mutation entry points, reconciliation worker/UI, no-double-Sheets cutover,
full gate, authenticated pilot and production migration/deploy remain incomplete.
Follow-up inspection refuted the apparent providerAccountId:null overwrite:
manual handle normalization rejects the colon in Swello's `partner:swello:<id>`
namespace, and ID-based attach already preserves providerAccountId. The actual
seam was moving an imported account to another deal while its verified mapping
still belonged to the first one; the next local slice guards that path.

Verification for this slice: 69 focused client/mapping/readiness/journal tests
passed in five files. Twenty-three real PostgreSQL journal tests passed on the
separate disposable localhost5435 `ripple_swello_journal_test` database. This
includes eight concurrent submissions and lease claims, a minute-long provider
response after lease expiry, exact receipt recovery after a simulated crash,
late stale outcomes, immutable payload replay, mapping/import concurrency,
revocation/ownership/disconnection changes, and transaction rollback. No live
provider request, production schema change, or credit movement was performed.


## Account UI and bounded import follow-up — local, not enabled

Forward-merged production PR1624 `75fafe1d3fbabe0bde5b4625da2aa3fdfc2abb42`.
`AdminSwelloMapping` reuses the product Card, semantic tokens and Inter. Admins
can inspect local mapping state and provide the numeric remote creator ID. The
server resolves the campaign owner and verifies the remote creator through the
existing typed GET before persisting the internal mapping. This is NOT an
implementation or verification of Swello's unknown remote mapping POST schema.
Status GET and POST use the existing boosted-accounts.attach permission; absent
flag/key, failed reads, malformed responses, stale campaign selection and failed
saves remain unavailable/retryable. No Swello key or provider envelope reaches UI.

The ID-based legacy attach path now guards ONLY the importer-owned Swello
namespace: locked mapping/account IDs, creator, platform, provider identity and
campaign must still agree. A normal or manual account follows its prior path.
The helper never moves an imported identity to another verified deal. Existing
manual handle upsert is unchanged. Account import is bounded to100accounts and
a120-second work budget per pass; each write transaction has1-second max wait
and3-second timeout. Deferred mappings retain their old lastSyncedAt position.

A separate integration patch was prepared for root review at
`/private/tmp/swello-account-import-integration.patch`; it mounts the new card
and registers a five-minute housekeeping-only account check with a shared
five-minute lock,15-minute heartbeat threshold and correct owner registry.
It reports disabled/missing configuration explicitly and never changes publishing.
The patch has NOT been applied to these shared files in this worktree.

Proof:152focused tests in10files,31palette tests,26real PostgreSQL journal/attach
tests, and typecheck passed. Real DB tests cover same-deal identity preservation,
unmapped normal PFM attach, wrong-deal attach racing sync/revocation and forged
provider identity. Desktop1440/mobile390 light/dark, unavailable and error states
were opened using the actual component and compiled product CSS with synthetic
HTTP fixtures. Browser form submission refreshed the returned persisted mapping.
This is component proof, not an authenticated Swello or production admin action.


### Import progress correction before cron activation

Review reproduced a wall-time starvation bug: two10ms-budget invocations with
11ms per-account work visited IDs `[200,200]`, never the second account.
`20260907171000_swello_account_sync_cursor` adds a nullable lastSyncedAccountId
on the verified creator mapping. Accounts are traversed by sorted stable remote
ID; each handled outcome, including unavailable/disconnected/slot_taken, advances
the cursor in the SAME transaction as its effects. A cursor-write failure rolls
back account creation/attribution. The creator rotates and the cursor clears only
after that traversal completes. Newly added lower IDs are handled next cycle.

Import now takes parent locks User→Campaign→CreatorMapping before child account
writes, matching the journal's parent order and avoiding the inversion that an
in-transaction cursor update would otherwise introduce. Cursor plus updatedAt
comparison prevents stale concurrent workers from moving progress backward.
This replaces the earlier whole-creator account-count budget, which did not solve
mid-creator wall-time exits. Both account-count and wall-time exits now preserve
forward progress. The cron remains inactive until reviewed integration.

Cursor correction verification:155focused tests in10files and30real PostgreSQL
tests passed, plus final typecheck exit0. The original wall-time regression failed
before and passed after. No production migration or worker activation occurred.
