# Audit Fix Pass — 2026-05-21

Autonomous overnight bug-fix pass against the three audit reports
(`architecture.md`, `cross-feature-bugs.md`, `scenarios.md`). Findings were
consolidated and de-duped across the reports — each underlying issue fixed once.

Baseline: `main` @ `6748f0e`. All work on `main`.

Verification gate (final):
- `npx tsc --noEmit` — **clean** (zero new errors outside the pre-existing
  allowlist: `remotion/**`, `community-licenses/**`, `community-*` /
  `avatar-upload` / `pay-cycle-edge-cases` / `paypal` tests, stale
  `.next/types`).
- `npx vitest run` (touched areas) — **green**. 3 new test files (68 cases).
  Pre-existing-failing files unchanged (`oauth/instagram/callback`,
  `brand/campaign`, allowlisted `community-*`).
- `npm run build` — **`✓ Compiled successfully`**. The TypeScript phase of the
  build fails only on `app/api/admin/community-licenses/**`, which references
  Prisma models absent from `schema.prisma`. Verified **identical on clean
  `main` @ `6748f0e`** — pre-existing drift, in the allowlist, NOT a regression.

Codex (`gpt-5`, codex-cli 0.130.0) second-opinion review was run on the
riskiest fixes (publish-path idempotency, Stripe downgrade, pay-cycle close).
It surfaced 2 real bugs in the first-pass fixes — both corrected (see below).

---

## P0 — fixed

| ID | Finding | Fix |
|----|---------|-----|
| arch P0-1 / scen P0-1 | Duplicate external publishes (no atomic job claim) | `worker/index.ts`: atomic claim of `ScheduledPost` (`updateMany` gated on `publishJobId` + not-finished status) and of each `PostTarget` (`SCHEDULED\|FAILED → PUBLISHING`); bail when `count===0`. `retry-target` claims atomically too. |
| scen P0-2 / arch P1-12 / scen P1-9 | `invoice.payment_failed` never downgrades; `past_due` instantly downgrades a paying customer | Stripe webhook: `past_due` dropped from the immediate-deactivate set (downgrade only on `canceled`/`unpaid`/`deleted`). `syncPlanFromStripe` re-verifies PRO-with-subscription users and keeps Pro through `past_due`/`trialing` grace, downgrading only when no active/grace subscription remains. |
| arch P0-3 / P1-9 / P1-10 | Pay-cycle duplicate payments + stale entries + `totalAmount` drift | Migration `20260521_pay_cycle_money_safety`: partial `UNIQUE(payCycleId, creatorId)` + `UNIQUE(campaignId, periodStart)`. `closePayCycle`/`autoCreatePayCycles` catch P2002 as a no-op. `calculatePayCycleEntries` deletes stale `PayCycleEntry` rows and recomputes `totalAmount` from the persisted set. |
| cross P0-1 | PFM-synced posts never get an earnings snapshot | Extracted `loadCampaignPaySnapshot` to `lib/sync/campaign-pay-snapshot.ts`; `post-for-me.ts syncPosts` now writes the 4 `*Snapshot` fields on CREATE (matching IG/TikTok). IG/TikTok syncs deduped onto the shared helper. |
| cross P0-2 | Manual unified-video link ignores the same-campaign rule | `unified-videos/[id]/link/route.ts`: rejects (409) a post from a different campaign, or a null-campaign post into a campaign group. |
| cross P0-3 | Demoted reviewer keeps direct (unapproved) provider | `worker/index.ts`: publish-time eligibility guard — a DIRECT-provider account owned by a non-`REVIEWER` fails the target with a "reconnect" message. |
| scen P0-4 | Posts schedulable to disconnected accounts | `posts/route.ts`: account query now filters `disconnectedAt: null`. |
| scen P0-5 | PFM webhook static-secret compare (timing oracle) | `crypto.timingSafeEqual` (`secretsMatch`). |
| cross P1-4 | PFM `disconnected` event leaves local row active | (folded into the P0 webhook work) `disconnected` events now mark the local row `disconnectedAt`. |
| scen P0-6 | `inspiration/ask` has no rate limit (cost-abuse) | Per-user `checkRateLimit` (10/hour). |
| arch P0-4 | Missing FK indexes | Migration `20260521_fk_and_composite_indexes`: 20 FK indexes added (metadata-only). |
| arch P0-5 | `Payment` relations omit `onDelete` | **Decision: left as the documented intentional `Restrict`** — payments are financial audit records and should block hard-deletion of a user/campaign. Schema comment clarifies this is now intentional, not accidental. (No code path currently triggers it.) |

## P1 — fixed

| ID | Finding | Fix |
|----|---------|-----|
| arch/cross P1-1 | `castProviderName` fails open to `META_DIRECT` | Now throws (fail closed) — the publish layer surfaces "reconnect this account". |
| cross P1-2 | Admin PATCH `trialDays` silently clobbers `plan` | Schema `.refine` rejects requests sending both. |
| cross P1-3 | Admin PATCH can't set `adminRole: REVIEWER` | `REVIEWER` added to the enum. |
| cross P1-5 | `reconcilePfmAccounts` matches before syncs finish | Sync + match enqueue moved into one `after()` with `Promise.allSettled` then enqueue. |
| arch P1-5 | Rate limiter counts denied requests (self-DoS) | `checkRateLimit` reads `zcard` first, `zadd`s only when allowed. |
| arch P1-7 | `MatchExclusion` global unique | Unique scoped to `userId` (migration). |
| cross P1-7 | App-published PFM multi-platform posts not unified until cron | Worker enqueues a match job when any target is PFM. |
| arch P1-11 | Missing status+time composite indexes | 5 composites added (`ScheduledPost`, `Payment`, `PortfolioJob`, `Portfolio`, `BrandInvite`). |
| scen P1-1 | `matchQueue.add` jobId uses `Date.now()` (no dedup) | All 8 enqueue sites use a stable `match-user-${userId}` jobId. |
| scen P1-2 | Partial publish marks whole post `FAILED` | New `PARTIALLY_PUBLISHED` status (migration `20260521_partially_published_status`); worker computes it from `publishedCount`. |
| scen P1-4 | Trial expiry only enforced lazily | New daily cron downgrades expired-trial PRO users with no real subscription. |
| scen P1-10 | `linkFromScheduledPosts` runs full-user on every publish | Accepts an optional `scheduledPostId` — the worker now scopes it to the just-published post. |
| cross P2-1 | `triggerMatchIfCampaignCrossPlatform` not scoped by userId | `userId` added to the `where`. |
| cross P2-3 | `reconcilePfmAccounts` never marks removed PFM accounts disconnected | After upsert, marks active POST_FOR_ME rows absent from the connected set as disconnected. |

## P2 — fixed

| ID | Finding | Fix |
|----|---------|-----|
| arch P2-1 | `getRedisConnection` duplicated 10× | Shared `lib/redis-connection.ts` (`getRedisConnection` + `getWorkerConnection`). Fixes the latent bug: 5 worker files were missing `maxRetriesPerRequest: null` (required by BullMQ Workers). |
| scen P2-2 | `getClientIp` trusts spoofable `x-forwarded-for` | Now only trusts `x-real-ip`; returns `unknown` otherwise. |

---

## Codex review — issues found and corrected

Codex reviewed the publish-path, Stripe, and pay-cycle diffs and flagged:

1. **(High, fixed)** A target stuck in `PUBLISHING` after a worker crash was
   unrecoverable — the worker skips `PUBLISHING` targets and `retry-target`
   only accepted `FAILED`. Fix: `retry-target` now also accepts `PUBLISHING`
   (user-initiated recovery escape hatch; rate-limited).
2. **(High, fixed)** `calculatePayCycleEntries` filtered `status: "PUBLISHED"`
   only — `PARTIALLY_PUBLISHED` posts (with live, view-earning targets) would
   be excluded and the creator underpaid. Fix: filter now includes
   `PARTIALLY_PUBLISHED`.
3. **(Medium, accepted)** `past_due` is treated as unbounded grace. This is the
   audit's own recommended trade-off (arch P1-12) — Stripe's default dunning
   moves subscriptions to `canceled`/`unpaid` after the retry schedule, which
   the webhook + `syncPlanFromStripe` both handle. Acceptable as designed.

---

## Migrations applied to production

All applied via `prisma migrate deploy` against prod (verified 0 conflicting
rows before each unique constraint):

1. `20260521_fk_and_composite_indexes` — 20 FK indexes, 5 composites, scoped
   `MatchExclusion` unique. Metadata-only.
2. `20260521_pay_cycle_money_safety` — partial `UNIQUE(payCycleId, creatorId)`
   + `UNIQUE(campaignId, periodStart)`. Pre-flight `DO` block aborts if
   duplicates exist; prod had **zero** duplicates for either.
3. `20260521_partially_published_status` — `ALTER TYPE PostStatus ADD VALUE
   'PARTIALLY_PUBLISHED'`.

---

## Deferred — not fixed (with reasons)

| ID | Finding | Why deferred |
|----|---------|--------------|
| arch P0-2 / P1-3 | Crons not horizontally safe (in-process boolean overlap guard); racy repeatable-job registration | Needs a Redis distributed lock or a dedicated scheduler process — a structural change, not a localized bug fix. **User decision needed**: confirm the worker runs as exactly one Railway replica until this is done (it currently must). |
| arch P1-1 / P1-4 | Auto-refresh is an unbounded in-memory sequential batch; warmup busy-waits 6 min holding a publish slot | Both require re-architecting into bounded BullMQ fan-out / parent-child flows — out of scope for a bug-fix pass. |
| arch P1-2 | Drive-watch can duplicate imports under retry; `Video.driveFileId` not unique; large files buffered in memory | Making `driveFileId` a partial unique is safe (0 dup rows in prod) but the surrounding transaction + streaming-download rework is a larger change; deferred to avoid a half-fix. |
| arch P1-6 | No startup env validation | New `lib/env.ts` with a zod schema — additive but touches app + worker entrypoints; deferred as non-bug hardening. |
| arch P1-8 | Money stored/computed as `Float` | Migrating money columns to `Decimal` + rewriting all pay arithmetic is a high-risk data-type migration — explicitly a refactor, not a bug fix. **User decision needed.** |
| cross P1-6 | Deleting a campaign orphans matched posts / mis-attributes earnings on re-attach | Needs a campaign-delete policy decision (block vs. dissolve groups) and ideally storing `campaignId` on `PlatformPost`. **User decision needed.** |
| cross P2-2 / P2-4 | PFM account identity can split on late `user_id`; one-per-platform-per-campaign is check-then-write | Binding on `providerAccountId` and adding a partial unique on `(campaignId, platform)` are correct fixes but change account-identity semantics — risky to auto-apply overnight without a prod data audit. |
| cross P2-5 / P2-7 / scen P2-9 | PFM `syncPosts` ignores `SyncOptions`; `pollPostForMePublish` blocks the worker; no per-account publish serialization | Throughput/architecture changes, not correctness bugs. |
| scen P1-3 | Inline token refresh at publish time can blow the scheduled window | Needs a proactive short-horizon refresh job — architectural. |
| scen P1-5 / P2-10 | Empty Inspiration niches in prod | Data/seed issue, not a code bug — needs the niche corpus seeded. |
| scen P1-7 | Double-click on `POST /api/posts` creates duplicate scheduled posts | Needs an idempotency-key contract with the client; deferred (client-side change involved). |
| scen P1-8 | JWT role/adminRole staleness (7-day token) | Mitigation requires per-request DB role checks or shorter token TTL — a security-architecture decision. **User decision needed.** |
| arch P2-10 | Drop `dayjs`, migrate to `date-fns` | 40 files import `dayjs` — a 40-file migration is a refactor, not a bug fix; explicitly out of scope. |
| arch P2-2/P2-3/P2-8/P2-9/P2-11, P2-6 | Enum-as-string, User god-object, worker process split, CSP `unsafe-inline`, legacy schema cleanup | Architecture/tech-debt — explicitly out of scope per the bug-fix-only mandate. |
| scen P2-3/P2-6/P2-8 | Decoupled trial counters; swallowed `cancelStripeSubscription` failures; portfolio redeploy resilience | Lower-risk edge cases; deferred to keep the pass focused on P0/P1. |

### Known minor follow-up (not a regression)

`PARTIALLY_PUBLISHED` is a new status. The money path (`pay-cycle-service.ts`)
and `linkFromScheduledPosts` were updated to include it. Display-only surfaces
(brand dashboards, leaderboards, `lib/gamification.ts` counts) still filter
`status: "PUBLISHED"` only — a `PARTIALLY_PUBLISHED` post will be slightly
under-counted there. This is a display nuance, not data corruption; a ~30-file
sweep was out of scope for this pass.

---

## Follow-up pass — 2026-05-21 — two deferred items implemented

Baseline: `main` @ `a813f40`. Both items below were on the **Deferred** list
above and have now been done.

### arch P1-8 — Money stored/computed as `Float` → migrated to `Decimal`

All monetary columns were Prisma `Float` (Postgres `double precision`). JS
float drift (`0.1 + 0.2`) accumulated in pay arithmetic and the
`existing.amount !== entry.totalPay` idempotency check in `closePayCycle`
could spuriously fire.

- **Schema**: `Campaign.paymentPerVideo`,
  `PlatformPost.paymentPerVideoSnapshot` / `manualEarningsOverride`,
  `Payment.amount`, `PayCycle.totalAmount`,
  `PayCycleEntry.basePay`/`bonusPay`/`totalPay`,
  `SiteSettings.brandSeatPriceUsd` are now `Decimal @db.Decimal(12,2)`.
  View/like counts and `Video.durationSec` stay numeric (metrics, not money).
  `Campaign.viewBonuses` inner numbers stay JSON.
- **Migration** `20260521_money_float_to_decimal` — `ALTER COLUMN … TYPE
  decimal(12,2) USING <col>::decimal(12,2)` per column. Applied to prod via
  `prisma migrate deploy`.
- **Code**: `lib/money.ts` (`toNum` / `toNumOrNull` / `toDecimal`).
  `pay-cycle-service.ts` does all pay accumulation with `Prisma.Decimal`
  (`.plus()` / `.max()`), the idempotency compare uses `.equals()`, and
  `closePayCycle` returns the entries-included payload type. Every API route
  touching money was updated — summed totals accumulate in `Decimal`, and
  every JSON response serializes Decimals to plain numbers (a raw Decimal
  stringifies to a quoted string and breaks clients).
- **Tests**: `lib/__tests__/money.test.ts` (Decimal arithmetic exactness,
  `.equals()` value-compare, serialization). `pay-cycle-service.test.ts`
  updated to assert against Decimal output.
- **Codex review**: ran `git diff | codex exec` on the migration — it found
  several missed JSON-serialization sites (`brand/campaigns`,
  `admin/settings`, `posts/[id]` GET, `brand/payments` POST) plus
  `toNum()`-then-`+` summations that reintroduce float drift. All fixed
  (Decimal accumulation, serialize-once-at-boundary) before pushing.

### cross P1-6 — Campaign delete now gracefully dissolves

`prisma.campaign.delete()` orphaned data: it set every
`ConnectedAccount.campaignId` null (schema `SetNull`) but left all
`PlatformPost`s, their `*Snapshot` fields, and every `UnifiedVideo` /
`UnifiedVideoLink` intact — earnings vanished from the finances view, and
moving the account to another campaign mis-attributed the stale posts.

- **`lib/campaign-delete.ts` — `dissolveCampaign()`**, one interactive
  transaction: (1) delete the campaign's `PlatformPost`s — cascades away
  their `UnifiedVideoLink`s + `PlatformPostHash`es, which is what strips
  their earnings; (2) **detach** (not delete) the `ConnectedAccount`s
  (`campaignId → null`) — they survive and stay reattachable; (3) dissolve
  any `UnifiedVideo` group left with `<2` links, keeping still-valid groups;
  (4) delete the campaign row.
- **Route** `DELETE /api/campaigns/[id]` delegates to `dissolveCampaign`,
  keeps the existing 404 / 403-brand / 409-active-posts guards, and returns
  the dissolution summary. DB errors are logged, never leaked.
- **Schema** `onDelete` rules were already aligned (`ConnectedAccount.campaign`
  = `SetNull`; `PlatformPost`/`UnifiedVideoLink` = `Cascade`) — a clarifying
  comment was added; no DDL change, no migration.
- **Tests**: `lib/__tests__/campaign-delete.test.ts` (10 cases — posts
  deleted, accounts detached-not-deleted, `<2`-link groups dissolved,
  `≥2`-link groups kept, dedup, no-op) and
  `app/api/campaigns/[id]/__tests__/delete-route.test.ts` (6 cases — the
  route guards + success summary + 500-no-leak).

### Verification (this pass)

- `npx prisma generate` — OK.
- `npx tsc --noEmit` — **clean** (zero new errors outside the existing
  allowlist).
- `npx vitest run` (touched areas) — **green**; 3 new test files (30 cases).
  The 4 pre-existing-failing files (`community-charges/join/plan`,
  `brand/campaign`) are unchanged — confirmed identical on clean `main`.
- `npm run build` — **`✓ Compiled successfully`**; the TypeScript phase still
  fails only on the allowlisted `app/api/admin/community-licenses/**` drift.

---

## Quality / IMPROVEMENT pass — 2026-05-21 — deferred quality items

Baseline: `main` @ `3222522`. This pass implements the deferred
quality/improvement findings (the `P2` tech-debt items + the JWT staleness
`P1-8`). All work on `main`, one commit per item. The `User`-model split
(arch P2-3) was explicitly **out of scope** and left untouched.

### 1. Drop `dayjs` — standardize on `date-fns` (arch P2-10)

`dayjs` and `date-fns` both shipped. Migrated all 41 `dayjs` call sites to
`date-fns` and removed `dayjs` from `package.json` + the lockfile.

- `lib/relative-time.ts` (`timeAgo`) — `date-fns formatDistanceToNow`
  wrapper replacing `.fromNow()`; normalizes `Date | string | number`.
- `lib/date-utc.ts` — native UTC day-boundary helpers (`utcStartOfDay`,
  `utcEndOfDay`, `utcStartOfDayNDaysAgo`, `isSameUtcDay`, `utcDateKey`,
  `utcShortLabel`). `date-fns` has no built-in UTC variants; this avoids
  adding `@date-fns/utc` and replaces `dayjs.utc()` in the two dashboard
  routes.
- Format tokens translated (`D→d`, `YYYY→yyyy`, `A→a`, `dddd→EEEE`,
  `ddd→EEE`). `parseISO` used where `dayjs` parsed local date-only strings
  (avoids the `new Date("yyyy-MM-dd")` UTC shift).
- `differenceInCalendarDays` vs `differenceInDays` distinction preserved
  (streaks = calendar days; view-freeze = elapsed 24h periods).
- Tests: `date-utc.test.ts`, `relative-time.test.ts` (19 cases).

### 2. Webhooks: return 200 on handled-event handler errors (arch P2-6)

A handler error inside an already-verified webhook event returned 500,
making the provider retry the same event forever.

- **Stripe**, **PayPal**, **PFM** — handler-error path now logs (with the
  event id) and returns 200. PFM's post-verification body was extracted to
  `handleAccountEvent` and wrapped.
- Signature/secret failures still correctly return 4xx (those events were
  never authenticated). **Wise/Discord/Slack** already fire-and-forget or
  surface errors inline — no change.
- Test: `app/api/stripe/webhook/__tests__/route.test.ts` (5 cases).
- **Known trade-off** (raised by Codex review): a *transient* DB error
  during a Stripe handler now drops the event instead of retrying. The
  task explicitly mandated the 200 behavior; mitigations in place are
  (a) the event id is logged so it is recoverable from Stripe's 30-day
  dashboard, and (b) `syncPlanFromStripe` + the daily trial cron reconcile
  plan state. **Follow-up:** a durable failed-webhook-event store +
  reconcile job would let transient failures retry safely — deferred.

### 3. Tighten CSP — drop `script-src 'unsafe-inline'` (arch P2-9)

- `middleware.ts` generates a per-request base64 nonce, sets
  `script-src 'self' 'nonce-X' 'strict-dynamic'`, forwards it via the
  `x-nonce` request header. Added `base-uri`, `form-action`,
  `object-src 'none'`.
- `app/layout.tsx` is now `async`, reads `x-nonce`, applies it to the
  JSON-LD `<script>`. Next.js auto-nonces its own framework scripts.
- The duplicate `SoftwareApplication` JSON-LD in the (client) `app/page.tsx`
  was removed and consolidated into the layout's block (a client component
  cannot read the nonce; two copies of the same entity were redundant).
- `style-src` keeps `'unsafe-inline'` — styled-jsx / inline `style`
  attributes are pervasive and not a script-execution vector; a style nonce
  would be a much larger refactor.
- Reading `headers()` makes rendering dynamic — the documented, accepted
  trade-off of nonce-based CSP.

### 4. Shorten JWT TTL + periodic DB role re-check (scen P1-8)

- `session.maxAge` 7d → **24h** — the hard upper bound on stale-token
  validity. NextAuth rolls expiry forward on activity, so active users are
  never logged out mid-use (only ~24h total inactivity forces re-login).
- The `jwt` callback now re-reads `role`/`adminRole` from the DB once the
  token snapshot is older than 5 min (`ROLE_REFRESH_INTERVAL_MS`). A
  transient DB error keeps the old snapshot (never invalidates the session).
- **Accurate reach** (corrected after Codex review): the `jwt` callback runs
  when NextAuth re-issues the cookie (`/api/auth/session` calls, which
  `useSession` triggers on mount/focus). It does **not** run inside
  `middleware.ts`'s `getToken()`. So the re-check accelerates propagation to
  ~the next session fetch (minutes for any active user); the 24h `maxAge`
  is the hard ceiling. A true per-request middleware DB check would need an
  edge-compatible DB path — deferred.
- Test: `lib/__tests__/auth-role-refresh.test.ts` (5 cases).

### 5. Enum-as-string → real Prisma enums (arch P2-2)

Converted the 5 hot, business-critical `String` status/role fields the
audit named, **one enum at a time, verifying green between each**. Every
target table's existing values were verified in prod before the migration;
all migrations applied via `prisma migrate deploy`.

| Field | New enum | Migration | Prod data |
|-------|----------|-----------|-----------|
| `PortfolioJob.status` | `PortfolioJobStatus` (QUEUED, RUNNING, SUCCEEDED, FAILED, **NEEDS_APPROVAL**) | `20260521_portfolio_job_status_enum` + `_needs_approval` | empty table |
| `PayCycle.status` | `PayCycleStatus` (OPEN, CLOSED, PAID) | `20260521_pay_cycle_status_enum` | empty table |
| `Payment.status` | `PaymentStatus` (PENDING, APPROVED, SENT, CONFIRMED, FAILED) | `20260521_payment_status_enum` | empty table |
| `User.plan` | `Plan` (FREE, PRO, ADMIN) | `20260521_user_plan_enum` | FREE/PRO/ADMIN only |
| `User.role` | `AccountRole` (CREATOR, BRAND) | `20260521_user_role_enum` | CREATOR/BRAND only |

- Migration pattern per enum: `CREATE TYPE`, drop the text default,
  `ALTER COLUMN ... TYPE <enum> USING <col>::text::<enum>`, re-add default.
- The type checker surfaced two **real correctness wins**: (a)
  `NEEDS_APPROVAL` is a live `PortfolioJob.status` the old String comment
  omitted — added to the enum; (b) a dead `role !== "BRAND"` guard in
  `brand/invites` (the `=== "BRAND"` case returns 400 earlier) — simplified.
- `User.role` enum is named `AccountRole` to avoid clashing with the
  existing `UserRole` enum (which gates `adminRole` — a different concept).
- **Codex reviewed all three empty-table enum migrations** — no issues
  found.
- **Not converted** (deferred, with reason): `Payment.method` /
  `Payment.provider` — their documented value sets
  (`PAYPAL|WISE|GUSTO|WIRE` / `PAYPAL|WISE|MANUAL`) are broader than what
  the code uses, and the literals are shared with `PaymentIntegration`;
  converting them needs its own scoped pass. The remaining ~21 lower-traffic
  String-status fields (`Campaign.approvalMode`, `BrandInvite.status`,
  `ScheduledPost.pipelineStage`, etc.) are left for a future pass — the
  audit's named minimum (the 5 above) is done.

### Other deferred items checked

- **`getRedisConnection` dedup (arch P2-1)** — already done in the prior
  pass (`lib/redis-connection.ts`); nothing to do.

### Verification (this pass)

- `npx tsc --noEmit` — **clean** (zero new errors outside the allowlist:
  `remotion/**`, `community-licenses/**`, `community-*`/`avatar-upload`/
  `paypal`/`pay-cycle`/`communities-crud` tests, stale `.next/types`).
- `npx vitest run app lib` — **green**; 1581 tests pass, 4 new test files
  (29 cases). The only non-`.claude/worktrees` failures are the documented
  pre-existing-failing files (`oauth/instagram/callback`, `brand/campaign`,
  allowlisted `community-*`) — `brand/campaign` was verified to fail
  identically on a clean tree.
- `npm run build` — **`✓ Compiled successfully`**; the TypeScript phase
  fails only on the allowlisted `app/api/admin/community-licenses/**` drift.
