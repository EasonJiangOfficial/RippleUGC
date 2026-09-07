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
