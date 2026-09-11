# Swello dispatch implementation brief — September 7

Status: proposed next slice; no credit or transport caller changes authorized by
this document alone. Base includes production75fafe1d3 and local journal/UI/cursor
commits throughb87ec0241. The server key and newer wire schemas are still absent.

## Outcome and credit policy

Owner intent: credits are taken out and the post actually reaches the partner
system; edits, cancellation and retries work. No direct owner quote requires
waiting until remote receipt to debit. Use the existing atomic DEBIT + durable
outbox pattern, with no new reservations. A local intent is pending delivery,
never a claim that Swello received or published anything. Unknown remote outcomes
remain pending/charged until independently reconciled. Confirmed total refusal
is compensated exactly once through the existing refund engine.

Do not invent a new partial-refund policy. Existing premium pricing fixes a
post's charge at its first charged platform count; later downward retargeting is
not refunded. Before supporting mixed accepted/refused targets, explicitly map
that existing policy and debit lineage. A partial remote outcome must remain
visible per target; it cannot be treated as total refusal or total success.

## Mapped current seams

- `lib/scheduling/enqueue.ts:enqueueScheduledPublish`: resolves destination,
  calls `recordScheduledPostPublishable`, then marks/writes Sheets or queues PFM.
  Its ordinary charge currently commits before the separate handoff marker.
- `lib/scheduling/hooks.ts`: existing `recordScheduledPostPublishable` and
  `premiumPostChargeState` own rates, net-paid state and refund-aware keys.
  `ScheduleIntent.tx` permits an atomic debit inside an existing transaction.
  `refundUnplaceableScheduledPost` already refuses compensation whenever a
  durable non-null handoff marker exists. Preserve that protection for unknown
  Swello work; use a separately verified refusal path for compensation.
- `lib/messaging/index.ts`: brand/public/creator approval uses the canonical
  final-video readiness guard, post lock, charge and approval CAS. It separately
  writes the Sheet after commit; approval must instead write the selected
  transport's durable intent in that SAME successful claim transaction.
- `app/api/posts/[id]/route.ts`: release-from-hold, reschedule, retarget,
  caption/media changes, delete and existing Sheet retraction paths are sibling
  entrances. They cannot leave a live remote job behind while reporting a local
  successful cancellation/replacement. Existing caller-side final/permission/
  plan gates remain; a Swello branch must not bypass them.
- `app/api/posts/route.ts`, Drive/batch scheduling and managed dispatch reach the
  common scheduling seam, but some charge at row creation. Reuse the existing
  paid/refund-aware charge lineage; do not add another per-operation posting fee.
- `lib/posts/recover-scheduled.ts`, `lib/drive/recover-targetless-shells.ts` and
  worker publish claims use `NOT_HANDED_OFF_WHERE` (`publishHandoff:null`).
  New non-null Swello markers naturally exclude them. Sheet recovery/writeback
  must continue selecting ONLY their own Sheet states.

## Safest bounded implementation sequence

1. Extract `prepareSwelloOperationInTx` without changing its public wrapper.
   Add an internal builder that derives the immutable request from the locked
   current post/targets/mappings rather than accepting a browser-supplied body.
   Keep it worker-safe: no Next/auth imports. Account/deal ownership, imported
   provider IDs, creator capability, connected state and schedulability are
   checked again in the transaction. Reuse current effective-plan/trial rules;
   a raw plan enum or pre-request entitlement snapshot is not authority.
2. Add an explicit partner transport choice and Swello handoff markers. Keep
   current premium eligibility and0.5-credit-per-platform pricing as one shared
   verdict; do not pretend `SHEET_PENDING` is a Swello record. When configured for
   Swello but missing credentials/verified contract, refuse before debit or
   intent; never silently fall back to Sheets or PFM. Default remains Sheets.
3. In the successful post/approval claim transaction, persist the complete
   immutable target-operation set and existing debit together. Insufficient
   credits, lost CAS, changed video/target or mapping means neither commits.
   Existing journal lock order is User→Campaign→Post→mapping/account→credit
   account. Caller transaction ordering must be reconciled before wiring the
   post-lock-first approval/retarget paths; no nested Prisma transactions or
   external HTTP inside the transaction.
4. Dispatch only committed intents outside the transaction. One independently
   mutable remote content item per independently mutable local account target
   avoids content-wide PATCH accidentally changing another selected target.
   Retain original keys/body on timeout. A receipt remains pending until exact
   reference/account/content/post identity is independently verified. Record
   requested and returned jittered per-target times; never claim the shared
   parent timestamp is every account's actual scheduled time.
5. Reconcile unknown/expired attempts and status changes with a bounded,
   paginated change feed, overlap timestamp boundaries and commit checkpoints
   with processed pages. Apply only freshly matching resource identities and
   source revision. Store null metrics as unknown, preserve earnings freeze and
   notification idempotence. The journal's receipt confirmation never means
   posted, paid earnings or fulfilled credits by itself.
6. Mutations create immutable revisions against the accepted content/post IDs.
   PATCH changes only verified supported fields. Replacement requires confirmed
   cancellation before creating another remote item;423/partial/timeout keeps
   unresolved targets intact. Never refund an unknown outcome or destroy its
   local/media identity. Recover external acceptance after local commit failure.

## Final video, target settings and Facebook coupling

Use `isApprovalVideoReady` and the existing editor-hold semantics. An attached
creator-finished video without an editor job is not required to invent an editor
approval. A real editor job still requires its delivered final attached to this
post; a manual board-column move cannot bypass that invariant. Pin video identity
and target selection through the claim; refresh a signed media URL only through
a defined new revision, never by mutating an already attempted request hash.

Local PostTargets hold TikTok privacy/comments/duet/stitch/commercial disclosure
and YouTube kids/privacy/title/category settings. The older Swello client exposes
caption/title/time/sound but not their full mapping. Capabilities must explicitly
validate these settings before any debit/dispatch. Unsupported selections are a
clear refusal, never silently dropped settings.

Facebook is a material blocker to an assumed four-target mapping:
- Ripple charges0.5 per local platform target; four targets quote2credits.
- `facebook_linked` is a capability of a remote account, not a Facebook account
  ID. The importer correctly does not create a synthetic Facebook account.
- The client has a `facebook_crosspost` request flag, but its current schedule
  response validation expects one returned post per supplied account ID. Posts
  contains an opaque `facebook` field with no validated newer readback schema.
- Therefore three remote account IDs plus an Instagram crosspost flag cannot be
  assumed to prove four independently accepted/posted targets. Exact target
  association, independent posted confirmation and mutation/refund coupling need
  the verified contract. Until then refuse the unsupported Facebook dispatch
  before charging, and keep normal PFM Facebook publishing unchanged.

## Proof required before activation

Real disposable PostgreSQL + actual route calls + stubbed provider boundary:
concurrent create/approve/release gives one charge and one complete operation set;
insufficient balance, unready final, changed video/owner/mapping or failed CAS
leaves no charge/intent; crash after debit+intent recovers one dispatch; provider
acceptance then failed local persistence recovers one exact receipt without
recharging; definitive total refusal refunds once; unknown/partial outcomes are
not refunded as total failure; retry after a real refund uses current ledger
lineage; stale mutation results cannot overwrite a new revision; caption/time/
replacement/cancel respect lock and partial outcomes. Assert zero Sheets/PFM
calls for Swello-selected fixtures and unchanged normal PFM behavior.

Contract fixtures must match supplied/verified schemas, not invented endpoints.
Where the contract is missing, exercise explicit unavailable/unsupported states.
Before live cutover: server auth probe, capability/reference/PATCH/cancel/change
feed evidence, real mapped pilot, pending Sheet audit, migrations, serialized
full gate, independent review, exact web+worker deployment and runtime readback.
No live post, cancellation, external message or production enablement is part of
this local implementation brief.

## Step 1 delivery and the next lock-order patch

The isolated source builder returns a frozen `ripple-swello-source-v1` object,
not a Swello request. It reads the current post and all targets, imported account
identities, effective paid/trial plan, attached original/delivered video, open
editor requests and canonical auto-edit approval gates in the caller's
transaction. No signing, transport, journal or credit writes occur. Only ordinary
Instagram source settings are currently representable without guessing the
missing capability contract; Facebook, TikTok/YouTube settings, custom covers,
first comments and Instagram trial reels refuse explicitly. This does not change
any existing PFM path. The separate low-level journal wrapper remains compatible;
`prepareSwelloOperationInTx` participates in its caller's rollback.

Do not splice the new InTx function into an arbitrary existing post-first
transaction. The following concrete integration edits must land together:

1. Add a shared **outermost** Swello parent-lock helper: read the candidate
   owner/campaign IDs, lock User → Campaign → ScheduledPost, re-read and compare
   those exact IDs. It must run before any post/target/editor/video/credit lock,
   not inside a nested transaction after one of those locks was taken. The
   journal's per-target advisory lock now follows those parent locks in both
   prepare and claim, so composing the two functions cannot invert that pair.
2. `lib/messaging/index.ts` approval transaction currently begins with the post
   lock around line788, then charges, then claims the approval. The explicit
   Swello branch must acquire parent locks first, re-read approval/video/targets,
   claim approval and target status in the same transaction, then build the
   source snapshot and complete operation set, and charge last. A lost claim or
   any readiness failure rolls the whole transaction back. The current builder
   deliberately requires SCHEDULED; it must see the transaction's successful
   approval claim, not accept PENDING_APPROVAL on a caller promise.
3. `app/api/posts/[id]/route.ts` has separate post-first promotion (~3285),
   retarget (~4059), re-hold (~4460), release (~4675), and deletion (~6078)
   transactions. For explicitly Swello-owned work, choose one outer transaction
   per mutation and acquire parent locks BEFORE these existing post locks. Read
   current target IDs there; preserve all existing status/job/version CAS checks.
   Retarget/release must not start another transaction through enqueue or refund.
   Do not change the ordinary Sheets/PFM ordering as a side effect of this work.
4. `lib/scheduling/enqueue.ts` currently calls the charge hook before a separate
   handoff. Its explicit Swello branch must bypass that split, use the same parent
   lock/source/intent/debit transaction, and wake dispatch only after commit.
   Creation/import callers which already charge must share the existing ledger
   reference and pass their transaction rather than enter a second debit path.
5. `lib/scheduling/hooks.ts` takes the credit-account lock for net-paid/reconcile
   work (~857); existing debit/account creation also has a separate account-
   creation advisory lock. Both belong AFTER all source identity/target/mapping
   locks. Never call the builder while holding either credit lock. Refund and
   reconciliation must use the same ordering if they also mutate the post; a
   credit-only callback must not later reach back to a parent post/user lock.
6. The builder additionally pins existing PostTarget, EditRequest and Video
   rows. Before runtime activation, audit editor finish/withdrawal, attachment,
   account rebind/revoke and cleanup writers for child-first → parent waits;
   any such writer participating in the same Swello post must acquire the shared
   parent lock first or be rewritten to CAS without crossing lock order. This
   audit is a release prerequisite, not a claim that moving four call sites
   establishes a global ordering.

Prove the resulting actual routes against disposable PostgreSQL: concurrent
approve/retarget/release/cancel and account revoke, a caller rollback after intent,
existing-charge reuse, fresh insufficient credit, no partial operation set,
blocked source replacement until commit, and bounded completion without a lock
cycle. No HTTP is permitted inside any of these database transactions. These
caller changes are proposed only; step 1 has no active callers or credit writes.

## Observed-receipt reconciliation slice

The account-import entry point now optionally calls the GET-only receipt
reconciler after a successful import. The admin kill switch
(`SiteSettings.swelloEnabled`, ON) plus the server key are required at that
entry point. **Superseded 2026-09-11:** this used to be two separate env flags,
`SWELLO_ACCOUNT_SYNC_ENABLED` and `SWELLO_RECEIPT_RECONCILIATION_ENABLED`; they
no longer exist. Owner: *"have a kill switch on admin dashboard not set as an
env"* — five Swello env toggles collapsed into one admin-dashboard switch,
seeded OFF. `SWELLO_API_KEY` is unchanged and stays in the environment: it is a
credential, not a flag. The shared worker
registration and its heartbeat text are unchanged by this slice; a later reviewed
message update may surface the returned `receipts` counts.

Only SCHEDULE operations in RECEIPT_PENDING with already-observed remote post and
content IDs are candidates. The supplied `client_reference` GET filter is used;
the returned post ID, numeric account/content IDs and platform must match. A
conflicting optional reference or repeated identity prevents confirmation. Missing
identity fields remain unresolved. Every page must finish before confirmation;
a match on a capped/incomplete traversal is insufficient. The account/mapping,
creator/campaign ownership and exact operation version are checked again under
locks after HTTP finishes. Confirmation uses the existing journal transition in
the same transaction, without a nested transaction.

The work budget is ten operations, six GETs and thirty seconds per tick; each
GET is capped at five seconds and each database transaction has a one-second
acquisition / three-second transaction timeout. An in-flight final database
transaction may run beyond the work deadline by its bounded timeout. No remote
mutation is sent. Unresolved checks rotate `updatedAt` with a version increment;
firstAttemptAt, leaseExpiresAt, receiptObservedAt, request hash/body,
idempotency key and reference are unchanged. This scheduling metadata is not a
provider updated_since checkpoint and must not be reused as one. One missing
receipt therefore cannot permanently starve later operations.

UNKNOWN/no-receipt operations are deliberately untouched. Confirmation means the
provider accepted the previously observed identity; even a GET status of posted
here does not mark a Ripple post published, create earnings/metrics, or debit or
refund credits. Those status and financial transitions still need their own
verified integration. No current production dispatch caller creates these
operations, and authenticated provider readback remains unverified until the key
is available. This slice does not make the publishing cutover ready.
