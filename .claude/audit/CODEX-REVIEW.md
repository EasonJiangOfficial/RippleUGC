# Codex Independent Review — RippleUGC Audit/Fix/Refactor

Independent second-model review of the entire audit-and-fix effort
(`6748f0e..3afd074` and the immediately following commits). Codex
(`codex-cli 0.130.0`, GPT-5-class) reviewed the changes in focused chunks;
Claude triaged each finding, fixed the real issues, and re-verified.

## How Codex was run

`git diff 6748f0e..HEAD -- <paths> | codex exec --skip-git-repo-check "<prompt>"`,
one focused chunk per area:

1. Publish / idempotency path — `worker/index.ts`, `posts/[id]/route.ts`,
   `retry-target/route.ts`, `post-for-me.ts`, `pfm-reconcile.ts`,
   `providers/index.ts`, `queue.ts`, `webhooks/post-for-me/route.ts`
2. Enum migrations — `schema.prisma`, the 5 enum migrations, `plan.ts`,
   `auth.ts`, `pay-cycle-service.ts`
3. Money / Decimal — `money.ts`, the Float→Decimal migrations,
   `pay-cycle-service.ts`, `campaign-pay-snapshot.ts`, money-touching routes
4. Redis cron lock — `cron-lock.ts`, `redis-connection.ts`
5. Campaign delete — `campaign-delete.ts`, `campaigns/[id]/route.ts`
6. CSP nonce — `middleware.ts`, `layout.tsx`
7. JWT TTL — `auth.ts`

## Findings — real issues vs false positives

### Publish / idempotency

| # | Codex finding | Verdict | Action |
|---|---------------|---------|--------|
| 1 | Post claim allows `PUBLISHING` in the predicate — not strictly exclusive | False positive (by design) | The `publishJobId` gate + per-target atomic claim are the real exclusivity guards; re-entry from `PUBLISHING` is required for retry/crash recovery. Documented in code. No change. |
| 2 | `retry-target`: TikTok/YouTube config validation runs **after** the `FAILED→PUBLISHING` claim — a validation 400 strands the target in `PUBLISHING` | **Real bug** | Moved both validations before the atomic claim so an early 400 leaves the target `FAILED`. |
| 3 | Retrying an already-`PUBLISHING` target has no concurrency guard → possible duplicate post | False positive (by design) | Documented manual escape-hatch; rate limit bounds it. No change. |
| 4 | Worker counts skipped `PUBLISHING` targets as failure without reconciliation | False positive (by design) | Intentional duplicate-avoidance; `retry-target` is the recovery path. No change. |
| 5 | `jobId: match-user-${userId}` is a permanently-stable id — a completed job stays in BullMQ's `removeOnComplete` retention set, so later match triggers for that user are silently dropped | **Real bug** | Added `matchJobId(userId)` helper appending a 60s time bucket; updated all 4 call sites (trigger, pfm-reconcile, webhook, worker). Burst-dedup preserved; later triggers no longer dropped. |
| 6 | Webhook acks 200 on **all** handler errors incl. transient DB errors | False positive (by design) | Documented audit P2-6 decision; reconcile cron heals missed bindings. No change. |
| 7 | Auto-refresh 50-min lock TTL can be exceeded by a long run | False positive (by design) | Documented TTL contract. No change. |

### Enum migrations

| Codex finding | Verdict |
|---------------|---------|
| Migrations applied before code deploy = drift risk | Process concern, not a code bug. The drift incident already happened and was resolved; deployed code now matches the migrated schema. Prisma serializes enum values as strings, so string-shaped ops still work. No change. |
| `PortfolioJobStatus` initial `CREATE TYPE` has 4 values; `NEEDS_APPROVAL` added by a follow-up migration | Not a bug. The follow-up `20260521_portfolio_job_status_needs_approval` uses `ADD VALUE IF NOT EXISTS` and sorts alphabetically **after** the enum migration. `NEEDS_APPROVAL` never existed as a pre-migration string value (enum migration verified zero rows), so the cast is total. Schema + code (`regenerate/route.ts`, admin routes) all use the value correctly. |
| Schema enum defs vs SQL `CREATE TYPE`, defaults, write-site literals | Verified by Codex — all 5 enums match (values, order, defaults). All write sites use valid enum members. No mismatches. |

### Money / Decimal

| Codex finding | Verdict | Action |
|---------------|---------|--------|
| `campaigns/route.ts` GET + POST return raw `Campaign` with `paymentPerVideo` as a Decimal — JSON-serializes to a string, breaks number-typed clients | **Real bug** | Serialized `paymentPerVideo` with `toNumOrNull` on both responses. |
| `posts/route.ts` POST returns a post with `campaign: true` included — same raw-Decimal leak | **Real bug** | Serialized `post.campaign.paymentPerVideo`. |
| `/api/finances` collapses Decimal→number then sums with `+`/`reduce` → binary float drift (`$0.30000000000000004`) | **Real bug** (display) | Added `roundCents()` helper; rounded the per-row `total` and the `totalEarned`/`thisMonth`/`avgPerVideo` summary aggregates. |
| Pay-cycle Decimal arithmetic (`.plus()`, `.max()`, `.lte()`, `.equals()`) | Verified correct by Codex. No change. |

### Redis cron lock

| Codex finding | Verdict | Action |
|---------------|---------|--------|
| No lock renewal/fencing if a job exceeds `ttlMs` | False positive (by design) | Documented contract: TTL MUST exceed worst-case runtime. No change. |
| Fail-open on Redis acquire error | False positive (by design) | Documented: a permanent skip is worse than a rare double-run. No change. |
| Invalid `ttlMs` (NaN/0/negative) silently degrades to unlocked execution forever | **Real bug** | Added a guard at the top of `withCronLock` that throws on a non-finite/non-positive TTL — a config error now fails loud instead of silently disabling the lock. |
| Acquire primitive (`SET NX PX`), Lua compare-and-delete release, connection handling | Verified correct by Codex. No change. |

### Campaign delete

| Codex finding | Verdict | Action |
|---------------|---------|--------|
| Campaigns with `Payment` rows cannot be deleted — `Payment.campaignId` is a required FK with no `onDelete` (default `Restrict`); `dissolveCampaign`'s `campaign.delete()` throws a FK violation → 500 + rollback | **Real bug (P1)** | Made `Payment.campaignId` nullable, FK `onDelete: SetNull` (preserves payout history — a Payment must outlive its campaign). New migration `20260521_payment_campaign_optional`. Fixed `payment.campaign?.name` access in the PayPal payout route. |
| TOCTOU between the active-post pre-flight count and `dissolveCampaign` | Acknowledged real but architectural — a queued post can still publish to detached accounts. Out of scope for a minimal fix; flagged for the user. |
| Concurrent sync can re-insert a `PlatformPost` after the snapshot read | Acknowledged real but narrow race; flagged for the user. |
| Authorization | Verified correct by Codex (session + `findFirst({id,userId})`). |

### CSP nonce

| Codex finding | Verdict | Action |
|---------------|---------|--------|
| The nonce-only CSP (`'unsafe-inline'` removed) blocks the inline `<script>` in `engagement/link-popup` — popup never clears cookies / signals opener | **Real bug (P1)** | Route reads `x-nonce` from the request and stamps `nonce="..."` on its inline `<script>`. |
| Same for OAuth popup completion pages — `lib/oauth-callback.ts` emits an un-nonced inline script used by all OAuth callbacks | **Real bug (P1)** | `popupCloseOrRedirect` now takes the `NextRequest`, reads `x-nonce`, stamps the nonce on the script. Updated all 5 OAuth callback routes (+ the instagram `redirectFail`/`redirectSuccess` wrappers). |
| App-render nonce path, no nonce reuse, framework scripts | Verified correct by Codex. |

### JWT TTL

| Codex finding | Verdict | Action |
|---------------|---------|--------|
| 5-min role re-check runs in the `jwt` callback, not in middleware `getToken()` — middleware sees stale `adminRole` until the cookie reissues | Inherent JWT-strategy limitation; already documented by the audit follow-up commit `b942ce0`. No change. |
| A deleted user keeps prior JWT privileges — re-check `findUnique` returns `null` but doesn't strip the token | **Real bug** | When the re-check finds no user, downgrade the token to least privilege (`role: CREATOR`, `adminRole: USER`). |
| Refresh-failure path bumps `roleCheckedAt` | False positive (by design) — avoids a query hot-loop. |
| 24h `maxAge` vs 5-min re-check | Observation of JWT semantics, not a bug. |

## Test-suite repair

The audit changed `lib/pay-cycle-service.ts` (added `payCycleEntry.deleteMany`,
`payCycleEntry.aggregate`, the `status: { in: [...] }` post filter, Decimal
money, and `closePayCycle` now recomputes entries) **without updating the
tests that exercise it**. Three test files broke as a result and were repaired:

- `__tests__/edge/pay-cycle-boundary.test.ts` — added `deleteMany`/`aggregate`
  to the prisma mock; updated `scheduledPost.findMany` to handle
  `status: { in: [...] }`.
- `__tests__/stress/pay-cycle-scale.test.ts` — added `deleteMany`/`aggregate`;
  `closePayCycle` now recomputes entries from posts, so `seedPayCycleWithEntries`
  now seeds the underlying posts; money assertions compare via `Number(...)`.
- `__tests__/flows/pay-cycle-creator-aggregation.test.ts` — added
  `deleteMany`/`aggregate`; `payCycle.update` mock now honors `include.entries`;
  `scheduledPost.findMany` handles `status: { in }` and `lt` upper bound;
  money assertions compare via `Number(...)`.
- `lib/matching/__tests__/trigger.test.ts` — added `matchJobId` to the
  `@/lib/queue` mock (required by the new helper).

All 3 pay-cycle files + the trigger file now pass (previously 11 + 5 failures).

## Final verification

- `npx tsc --noEmit` — **green** for all audit + fix files. Remaining errors are
  pre-existing allowlisted only (`remotion/**`, `community-*`, `avatar-upload`,
  `pay-cycle-edge-cases`, the `paypal` test tuple — all confirmed present on the
  pre-audit baseline).
- `npx vitest run` — **10 failures, all in 6 allowlisted files**
  (`communities-crud`, `community-charges`, `community-join`, `community-plan`,
  `brand-campaign`, `oauth-instagram-callback`). All confirmed identical on the
  baseline — zero regressions. The 16 audit-broken pay-cycle/trigger test
  failures are fixed.
- `npm run build` — **`✓ Compiled successfully`**. Type-check phase then fails
  only on the pre-existing allowlisted `community-licenses` route
  (`prisma.communityLicenseAgreement` — a model referenced in code but never
  added to the schema; confirmed red on the pre-audit baseline). No audit-fix
  code introduces any build regression.

## Still needs the user's attention

- **`community-licenses` route breaks the build** — `prisma.communityLicenseAgreement`
  is referenced in `app/api/admin/community-licenses/[id]/audit/route.ts` but
  the model does not exist in `prisma/schema.prisma`. Pre-existing, outside
  audit scope, but it keeps `npm run build` red. Either add the model or remove
  the route.
- **Campaign-delete TOCTOU** (Codex finding) — a post enqueued between the
  pre-flight active-post count and `dissolveCampaign` can still publish to
  now-detached accounts. A robust fix needs the delete to cancel in-flight
  publish jobs or the worker to verify campaign existence before publishing.
- **Stray vitest scope** — `.claude/worktrees/agent-*/node_modules` (a leftover
  worktree from another agent session) is matched by the vitest `include` glob
  and pollutes the run with `tsconfig-paths` package tests. Harmless but noisy;
  consider tightening the `exclude` in `vitest.config.ts` or removing the
  worktree.
