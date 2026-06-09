# System-Health Alerting + Proactive Capacity Early-Warning

**Status:** Plan (not yet implemented)
**Author:** synthesized from investigation findings
**Scope:** TWO features that share the same email seam (EmailOutbox) and the same cron seam (`worker/index.ts` + `safeWithCronLock`):

1. **Feature A — Admin email on new system-health alerts.** When a new/reopened `SystemAlert` (severity ERROR/CRITICAL) is filed, email the admin. Batched as a short-window **digest** (not per-alert) and deduped through the EmailOutbox `messageKey`.
2. **Feature B — Proactive tech-stack capacity early-warning.** A **daily** cron computes usage vs each provider's **configurable** limit, trips at 80%/90% thresholds, and emails the admin an early warning naming what is near capacity + projected runway. Providers with no usage API degrade gracefully (estimate from our own DB/Redis counters).

Both reuse existing infrastructure only — no new email path, no new scheduler, no new queue (per `patterns.md` "one email path / one queue / reuse the stack").

---

## 0. Grounding — the real mechanisms we build on

| Concern | Real mechanism (file:line) | Note |
|---|---|---|
| System-health model | `SystemAlert` — `prisma/schema.prisma:1888` | Single write entry point `recordAlert()` `lib/alerts/record.ts:133`; upsert on `fingerprint = sha256(source:code)`; `occurrenceCount++`, `lastSeenAt`, auto-reopen + `reopenCount`. NEVER sends email, NEVER throws. |
| DB-write storm throttle | `lib/alerts/throttle.ts` (WINDOW=5s, MAX=1) via `shouldRecordAlert()` `lib/alerts/record.ts:147` | Storm protection for the **DB write only** — NOT an email-dedup mechanism. Do not reuse it for email cadence. |
| Admin read path (no push) | `GET /api/admin/alerts`, `/api/admin/alerts/count` (polled 30s), `POST /api/admin/alerts/[id]/resolve`; UI `app/admin/components/AdminSystemHealthTab.tsx` | Today an admin only sees an alert if they open the dashboard. |
| Reserved-but-unbuilt push side-channel | `ALERT_SOURCES.ALERT_WEBHOOK_DISPATCH` (`lib/alerts/registry.ts:35`) + `ALERT_CODES.ALERT_WEBHOOK_DELIVERY_FAILED` | Scaffolded, never implemented. We name our new sources off the Cron block instead. |
| Durable email path | `enqueueEmail()` `lib/email/outbox.ts:76` → `EmailOutbox` (PENDING) → `worker/email-outbox.ts` drain ~60s → `getProviderChain()` `[Resend, SES]` `lib/email/providers.ts` | `enqueueEmail` is **idempotent on `messageKey`** (`lib/email/outbox.ts:82-114`): re-enqueue returns `{deduped:true}` and sends nothing. This is our free dedupe primitive. |
| From-address | `RESEND_FROM ?? "RippleUGC <noreply@rippleugc.com>"` `lib/email/providers.ts:55` | Handled by provider — we do not set it. |
| Admin recipient convention | `ADMIN_EMAIL = process.env.CONTACT_EMAIL ?? "noreply@rippleugc.com"` `lib/portfolio/email.ts:24` | Promote to a shared constant. |
| Cron scheduling | `cron.schedule(expr, () => void safeWithCronLock(name, ttlMs, fn))`; `import cron from "node-cron"` `worker/index.ts:87`; `safeWithCronLock` defined `worker/index.ts:214-231` → `withCronLock` `lib/cron-lock.ts:186` (Redis `SET NX PX`, key `lock:cron:<name>`, token-checked release, TTL heartbeat renewal, **fail-CLOSED** on Redis error). | Daily-ness = the cron **expression**, not the lock. node-cron uses server-local TZ; Railway is UTC. |
| Best direct-cron template | token-refresh `worker/index.ts:1694-1715` | heartbeat ok/error + `recordAlert` on catch. Copy this shape exactly. |
| Heartbeat registry | `ServiceName` union `lib/worker-heartbeat.ts:15-25` + `STALE_THRESHOLDS` `:42-56` (daily = `25 * 60 * 60 * 1000`) | Must extend both for each new daily job. |
| Proven self-metering pattern | `lib/inspiration/asr-budget.ts` (Deepgram minutes, Redis ZSET `inspiration:asr:minutes:YYYY-MM-DD`, fail-open, 48h expiry; env cap `DEEPGRAM_DAILY_MINUTES_LIMIT`) | Canonical template to clone for RapidAPI/PFM/OpenAI/Resend counters. |
| Existing usage panel | `GET /api/admin/usage` `app/api/admin/usage/route.ts` (DB counts + per-day `$queryRaw`); flat `AVG_VIDEO_SIZE_MB=40` `:15`; tier-from-rowcount heuristic `:142-147`; bogus email proxy "users with failed posts" `:71-77` | We replace the heuristics with real numbers and feed the same numbers into the capacity check. |
| Existing cost panel | `GET/PATCH /api/admin/costs` `app/api/admin/costs/route.ts` — auto-fetches only Stripe `fetchStripeRevenue()` `:29-57`; everything else manual in `SiteSettings.costOverrides`; `EDITABLE_SERVICES` `:83` | Provider limits config can be surfaced/edited here later (Phase 6, optional). |
| Real storage figure (unused today) | `Video.sizeBytes` BigInt `prisma/schema.prisma` (~`:367`) | `SUM(sizeBytes)` replaces the 40 MB guess. |
| Real email-sent figure | `EmailOutbox` `prisma/schema.prisma:1963-1991`, status `SENT` + `provider` + `sentAt` (stamped `lib/email/outbox.ts:383-389`) | `COUNT(status='SENT', provider, sentAt>=monthStart)` replaces the bogus proxy. |

**Hard rules carried from findings:**
- DO NOT add email inside `recordAlert()` — it is on every worker/route failure hot-path, must stay fast (1.5s timeout, `lib/alerts/record.ts:120-122`) and never throw. All email logic lives in crons.
- DO NOT reuse `lib/alerts/throttle.ts` for email dedup.
- DO NOT add `node-cron` or worker code into the Next.js app (`CLAUDE.md`). No Vercel Cron — reuse the worker's Redis/cron-lock stack.
- Storage is **AWS S3**, not Supabase Storage (`lib/storage.ts`). Supabase = Postgres only.

---

## Phase breakdown (overview)

| Phase | Deliverable | Depends on |
|---|---|---|
| **P0** | Shared constants + env + provider-limits config + (optional) `UsageSnapshot` model | — |
| **P1** | Self-metering counters for no-usage-API providers (clone asr-budget) | P0 |
| **P2** | Usage collectors `lib/capacity/collectors.ts` (authoritative reads + estimates + graceful degradation) | P0, P1 |
| **P3** | Threshold engine + runway projection `lib/capacity/evaluate.ts` | P2 |
| **P4** | Email templates + send helpers (digest + capacity), through outbox | P0 |
| **P5** | Feature A cron: `health-alert-digest` (every 10 min) | P4 |
| **P6** | Feature B cron: `capacity-check` (daily) + snapshot write + heartbeat + registry source | P2,P3,P4,(opt P0 snapshot) |
| **P7** | (Optional) surface limits/usage in `/api/admin/costs` + `/api/admin/usage` + admin UI | P2,P3 |
| **P8** | Tests (unit + integration + boundary matrix) | all |
| **P9** | Build verification + parallel-agent + Codex review + commit | all |

---

## Phase 0 — Foundations: constants, env, config, (optional) snapshot model

### 0.1 Shared admin-recipient constant
Create `lib/admin-recipients.ts`:
```ts
// Promotes the convention at lib/portfolio/email.ts:24 to one shared place.
export function adminEmails(): string[] {
  // Comma-split list, falls back to CONTACT_EMAIL, then the repo default.
  const raw = process.env.ADMIN_ALERT_EMAILS
    ?? process.env.CONTACT_EMAIL
    ?? "noreply@rippleugc.com";
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}
```
Resolves open question "who receives" → comma-split env (option a), simplest, no per-user query. Per-recipient `messageKey` suffix keeps outbox dedupe correct (see P4).

### 0.2 Provider-limits config (the "configurable limit" the task requires)
Create `lib/capacity/limits.ts` — a single typed, env-overridable registry. Every limit has a sane default and an env override so ops can retune without a deploy.

```ts
export type LimitUnit = "count" | "bytes" | "minutes" | "emails";
export interface ProviderLimit {
  id: string;                 // "resend", "rapidapi:tiktok-api23", "supabase:db", ...
  label: string;
  unit: LimitUnit;
  period: "month" | "day" | "absolute"; // absolute = standing capacity (e.g. DB size)
  limit: number;              // resolved from env or default
  warnPct: number;            // default 0.80
  critPct: number;            // default 0.90
  hasUsageApi: boolean;       // false → estimated, surfaced as "(est.)"
}
```
Defaults (each overridable via env — see §Env vars):
- `resend` — emails/month, default `3000` (matches costs route default `app/api/admin/costs/route.ts:64`), `hasUsageApi:false` (counted from EmailOutbox).
- `rapidapi:instagram-looter2` and `rapidapi:tiktok-api23` — requests/month, separate quotas, `hasUsageApi:false` (estimated from counters; prefer header capture if present).
- `deepgram` — minutes/day, default from `DEEPGRAM_DAILY_MINUTES_LIMIT` (already exists, `lib/inspiration/asr-budget.ts:32`), `hasUsageApi:false` but **authoritative** (we own the ZSET).
- `openai:embeddings` — tokens/month (estimated from `embedText()` chokepoint), `hasUsageApi:false`.
- `post-for-me` — publishes/month (countable from DB + counter), `hasUsageApi:false`.
- `supabase:db` — bytes (absolute), `hasUsageApi:true` via `pg_database_size()` (free, self-served).
- `s3:storage` — bytes (absolute), authoritative via `SUM(Video.sizeBytes)`.
- `redis:memory` — bytes (absolute), authoritative via `INFO memory` `used_memory`/`maxmemory`.

`warnPct`/`critPct` global defaults `0.80`/`0.90`, overridable globally via `CAPACITY_WARN_PCT`/`CAPACITY_CRIT_PCT` and per-provider via `CAPACITY_<ID>_WARN_PCT` etc. Validate all env at module load with a small zod schema (per typescript coding-style) and fall back to defaults on parse failure (fail-open: a misconfigured limit must never crash the daily cron).

### 0.3 (Optional but recommended) `UsageSnapshot` model — historical trend + runway
Redis day-counters expire in 48h (`asr-budget.ts:89`) → no month-over-month trend and no runway slope. Add one small table so the daily cron persists a row and the projection can use a multi-day slope.

`prisma/schema.prisma` (new model, near other admin/ops models):
```prisma
model UsageSnapshot {
  id        String   @id @default(cuid())
  capturedAt DateTime @default(now())
  day       String   // UTC YYYY-MM-DD, unique
  metrics   Json     // { "resend": {used, limit}, "s3:storage": {...}, ... }
  @@unique([day])
  @@index([capturedAt])
}
```
Migration via the Prisma MCP `migrate-dev` (worktree-safe). If we choose NOT to add this in v1, runway falls back to a coarse "month-to-date linear extrapolation" using the within-period counter only (still useful; see P3).

### Deliverables
- `lib/admin-recipients.ts`, `lib/capacity/limits.ts`, (opt) `UsageSnapshot` migration.

---

## Phase 1 — Self-metering counters (clone asr-budget) for no-usage-API providers

Clone the proven Redis pattern in `lib/inspiration/asr-budget.ts` into a generic counter so RapidAPI/PFM/OpenAI get real call counts. Fail-open, UTC bucket, expiry.

Create `lib/capacity/counters.ts`:
```ts
import { getPublisher } from "@/lib/redis-pubsub";
// key: usage:<id>:<YYYY-MM[-DD]>  — period decides granularity
export async function incrUsage(id: string, by = 1, period: "month"|"day" = "month"): Promise<void> { /* INCRBY + EXPIRE, fail-open */ }
export async function readUsage(id: string, period: "month"|"day"): Promise<number> { /* GET ?? 0, fail-open → 0 */ }
```
Instrument the **single chokepoint** per provider (we already funnel each provider through one place):
- RapidAPI: `looter2Headers()` in `lib/scrape/looter2.ts` → `incrUsage("rapidapi:instagram-looter2")`; the tiktok-api23 header site in `lib/scrape/tiktok-inspiration.ts` (+ `hashtag-discovery.ts`) → `incrUsage("rapidapi:tiktok-api23")`. **Also** capture `x-ratelimit-requests-remaining` / `-limit` response headers when present and stash the latest in Redis (`usage:rapidapi:<host>:headers`) — when present this is authoritative and beats the estimate.
- Post-for-Me: at publish success in `lib/providers/post-for-me.ts` (`providerPostId` set, `:362`) → `incrUsage("post-for-me")`.
- OpenAI embeddings: in `embedText()` `lib/inspiration/openai.ts` → `incrUsage("openai:embeddings", approxTokens)` where `approxTokens ≈ inputChars/4`.

> Counters are **best-effort** and fail-open — a Redis blip must not break scraping/publishing/embedding. Mirror asr-budget's try/catch-returns-default contract exactly.

---

## Phase 2 — Usage collectors with graceful degradation

Create `lib/capacity/collectors.ts`. One async collector per provider returning `{ id, used, limit, hasUsageApi, estimated }`. Each is independently try/caught so one failing provider never blanks the whole report (collect with `Promise.allSettled`).

| Provider | Source of `used` | Authoritative? |
|---|---|---|
| Supabase DB | `prisma.$queryRaw\`SELECT pg_database_size(current_database())\`` | YES (free) |
| S3 storage | `prisma.video.aggregate({ _sum: { sizeBytes: true } })` (`schema:~367`) | YES (our DB) |
| Redis | `getPublisher().info("memory")` → parse `used_memory`/`maxmemory`; `DBSIZE` for key count | YES (live) |
| Resend emails | `prisma.emailOutbox.count({ where:{ status:"SENT", provider:"resend", sentAt:{ gte: monthStart } } })` — replaces bogus proxy `usage/route.ts:71-77` | YES (our DB) |
| Deepgram | sum month-to-date from `asrBudgetKey()` ZSETs (`asr-budget.ts:43`) | YES (our Redis) |
| RapidAPI ×2 | header snapshot if present, else `readUsage("rapidapi:<host>")` | header=YES, else est. |
| Post-for-Me | `readUsage("post-for-me")` and/or `PlatformPost` count where `scheduledPostTargetId` set | estimated |
| OpenAI | `readUsage("openai:embeddings")` (approx tokens) | estimated |

**Graceful degradation contract:** if a collector cannot read its number (e.g. Redis down for a counter-only provider), it returns `used:null, estimated:true` and the evaluator emits a "visibility gap" line ("RapidAPI usage unknown this run") rather than a false all-clear. Authoritative collectors that throw return `null` too — never `0` (a silent 0 would mask a real near-limit condition).

---

## Phase 3 — Threshold engine + runway projection

Create `lib/capacity/evaluate.ts`:
```ts
export type CapacityLevel = "ok" | "warn" | "crit";
export interface CapacityFinding {
  id: string; label: string; level: CapacityLevel;
  used: number | null; limit: number; pct: number | null;
  estimated: boolean; runwayDays: number | null; // null = can't project
}
export function evaluate(collected, limits): CapacityFinding[];
```
Logic:
- `pct = used/limit`. `level = pct>=critPct ? "crit" : pct>=warnPct ? "warn" : "ok"`.
- **Boundary semantics fixed up front:** thresholds are `>=` (exactly 80.0% trips warn, exactly 90.0% trips crit). `used===limit` → crit. `used>limit` (over quota) → crit, `pct` clamped for display but flagged "OVER".
- `used===null` → `level:"unknown"` surfaced as a visibility-gap line (never "ok").
- **Runway:** if `UsageSnapshot` exists, slope = least-squares over the last N days of this metric → `runwayDays = (limit-used)/dailyDelta` (only when `dailyDelta>0`). Without snapshots, fall back to: for `period:"month"` counters, `projectedMonthEnd = used * (daysInMonth / dayOfMonth)`; runway = days until projected crosses limit. Absolute metrics (DB/S3/Redis) need ≥2 snapshots → `runwayDays:null` until history exists.
- Only `warn`/`crit`/`unknown` findings go in the email; `ok` ones are summarized as a count.

---

## Phase 4 — Email templates + send helpers (through the outbox)

Create `lib/email/admin-alerts.ts` (server/worker-only; no React). Plain HTML strings, same style as `lib/portfolio/email.ts`.

### 4.1 Health digest email — `sendHealthAlertDigest(alerts, windowKey)`
- Subject: `[RippleUGC] {n} new system-health alert(s) — {maxSeverity}`.
- Body table: one row per `SystemAlert` with `severity · source:code · occurrenceCount · lastSeenAt · message excerpt` + link to `/admin` System Health tab.
- For each recipient from `adminEmails()`: `enqueueEmail({ messageKey: \`health-digest:${windowKey}:${recipient}\`, to: recipient, subject, html })`. Per-recipient suffix keeps dedupe correct across multiple admins.

### 4.2 Capacity early-warning email — `sendCapacityWarning(findings, dayKey)`
- Subject: `[RippleUGC] Capacity warning — {critCount} critical / {warnCount} near limit`.
- Body: sorted crit→warn→unknown; each line `label — used/limit (pct%) {est.} · runway ~{runwayDays}d`. Footer lists which providers are estimated and which couldn't be read this run.
- Per recipient: `enqueueEmail({ messageKey: \`capacity:${dayKey}:${recipient}\`, ... })`.

> All sends go **only** through `enqueueEmail` → `worker/email-outbox.ts` drain → Resend/SES chain. No direct Resend call (one-email-path principle). From-address is the provider's job.

---

## Phase 5 — Feature A cron: health-alert digest (every ~10 min)

In `worker/index.ts`, alongside the other crons (~`:1692-1933`), add — copying the token-refresh shape (`:1694-1715`):

```ts
// ─── System-health alert digest — every 10 min ───────────────────────────
cron.schedule("*/10 * * * *", () => {
  void safeWithCronLock("health-alert-digest", 5 * 60 * 1000, async () => {
    const start = Date.now();
    try {
      const sinceMs = 11 * 60 * 1000; // overlap the 10-min cadence slightly
      const alerts = await prisma.systemAlert.findMany({
        where: {
          resolvedAt: null,
          severity: { in: ["ERROR", "CRITICAL"] },
          lastSeenAt: { gt: new Date(Date.now() - sinceMs) },
        },
        orderBy: [{ severity: "desc" }, { lastSeenAt: "desc" }],
        take: 50,
      });
      if (alerts.length > 0) {
        const windowKey = bucket10min(new Date()); // e.g. 2026-06-08-1430
        await sendHealthAlertDigest(alerts, windowKey);
      }
      await heartbeat("health-alert-digest", "ok", `${alerts.length} alert(s)`, Date.now() - start);
    } catch (e) {
      await heartbeat("health-alert-digest", "error", msg(e), Date.now() - start);
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_HEALTH_ALERT_DIGEST, // new in registry
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: msg(e), error: e,
      });
    }
  });
});
```

**Why digest, not per-alert:** `recordAlert` already collapses repeats of the same `source:code` by fingerprint (`occurrenceCount++`), but a NEW distinct failure mode still makes a new row — a per-row email would fire on every new code (e.g. a bad deploy throwing 8 codes = 8 emails). The 10-min window batches a burst into one email. **Dedupe across ticks:** `messageKey = health-digest:<10min-bucket>:<recipient>` makes a single window send exactly once even if two replicas race (only one holds the cron-lock anyway). Resolve-then-reopen re-notifies because `lastSeenAt` advances and the alert re-enters the window (and a later refinement could key on `${alert.id}:${reopenCount}` for per-alert granularity).

**Registry/heartbeat additions:** add `CRON_HEALTH_ALERT_DIGEST: "cron/health-alert-digest"` to `ALERT_SOURCES` (`lib/alerts/registry.ts:38-45`); add `"health-alert-digest"` to `ServiceName` (`lib/worker-heartbeat.ts:15-25`) with `STALE_THRESHOLDS` `20 * 60 * 1000` (20 min — it runs every 10).

---

## Phase 6 — Feature B cron: daily capacity-check

Keep `worker/index.ts` thin: the cron body just calls a lib fn. **Direct pattern** (token-refresh shape) — the check is read-heavy but quick. Pick a free UTC hour (taken: 2 token-refresh, 3:30 cleanup, 4 reconciler, 5 stripe, 6 metric-refresh, 9 token-expiry, 9:30 trial-end). Use **07:00**.

```ts
// ─── Provider capacity check — daily at 07:00 UTC ────────────────────────
cron.schedule("0 7 * * *", () => {
  void safeWithCronLock("capacity-check", 10 * 60 * 1000, async () => {
    const start = Date.now();
    try {
      const findings = await runCapacityCheck(); // lib/capacity/run.ts
      await heartbeat("capacity-check", "ok",
        `${findings.crit} crit / ${findings.warn} warn`, Date.now() - start);
    } catch (e) {
      await heartbeat("capacity-check", "error", msg(e), Date.now() - start);
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_CAPACITY_CHECK, // new in registry
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: msg(e), error: e,
      });
    }
  });
});
```

`lib/capacity/run.ts#runCapacityCheck()`:
1. `collect()` (P2, `Promise.allSettled`).
2. (opt) write a `UsageSnapshot` row for today (idempotent on `day`).
3. `evaluate(collected, limits())` (P3).
4. If any `crit`/`warn`/`unknown`: `sendCapacityWarning(findings, dayKey)` (P4). Dedupe key `capacity:<YYYY-MM-DD>:<recipient>` → at most one capacity email per UTC day even if the cron is retried.
5. Optionally file a `SystemAlert` (`source: CRON_CAPACITY_CHECK`, severity WARN/ERROR mapped from worst level) so the near-limit condition is ALSO visible in the admin System Health tab and feeds Feature A — nice symmetry, no extra email (digest already deduped).

**Registry/heartbeat additions:** `CRON_CAPACITY_CHECK: "cron/capacity-check"`; `ServiceName "capacity-check"` with `STALE_THRESHOLDS` `25 * 60 * 60 * 1000` (daily). UTC certainty: 07:00 fixed is fine on Railway-UTC; if exact UTC ever matters, switch to hourly `"0 * * * *"` + early-return unless `getUTCHours()===7` (pattern at `worker/index.ts:2049-2054`).

---

## Phase 7 (optional) — Surface in admin panels

- `/api/admin/usage` (`app/api/admin/usage/route.ts`): replace `AVG_VIDEO_SIZE_MB` (`:15`) with `SUM(Video.sizeBytes)`; replace the failed-post email proxy (`:71-77`) with the EmailOutbox SENT count; replace the rowcount tier heuristic (`:142-147`) with `pg_database_size()`. Add a `capacity` block from `evaluate()`.
- `/api/admin/costs` (`route.ts`): add provider-limit + usage% to each `ServiceCost`; let `EDITABLE_SERVICES` (`:83`) edit the limits (persist to `SiteSettings.costOverrides`, read back into `limits()`).
- `AdminSystemHealthTab.tsx`: add a "Capacity" sub-panel reading the new fields (no new poller — fold into existing 30s count poll if desired).

This phase is **deferrable** — Features A & B are fully functional via email without UI.

---

## Env vars to add (`.env.example` + Railway worker + Vercel)

| Var | Default | Purpose |
|---|---|---|
| `ADMIN_ALERT_EMAILS` | falls back to `CONTACT_EMAIL` → `noreply@rippleugc.com` | comma-split admin recipients |
| `CAPACITY_WARN_PCT` / `CAPACITY_CRIT_PCT` | `0.80` / `0.90` | global thresholds |
| `RESEND_MONTHLY_LIMIT` | `3000` | Resend plan cap |
| `RAPIDAPI_INSTAGRAM_LOOTER2_MONTHLY_LIMIT` | (set per plan) | looter2 quota |
| `RAPIDAPI_TIKTOK_API23_MONTHLY_LIMIT` | (set per plan) | tiktok-api23 quota |
| `POST_FOR_ME_MONTHLY_LIMIT` | (set per plan) | PFM publishes cap |
| `OPENAI_EMBEDDINGS_MONTHLY_TOKEN_LIMIT` | (set per plan) | OpenAI cap |
| `SUPABASE_DB_BYTES_LIMIT` | tier bytes | DB size cap |
| `S3_STORAGE_BYTES_LIMIT` | tier/budget bytes | storage cap |
| `REDIS_MAXMEMORY_BYTES` | from `INFO maxmemory` if 0 | Redis cap |
| `DEEPGRAM_DAILY_MINUTES_LIMIT` | already exists | reused as-is |
| `CONTACT_EMAIL`, `RESEND_FROM` | already exist | reused |

All limit vars are optional — a missing one disables that provider's check (collector returns `estimated:true` / skipped) rather than crashing.

---

## Phase 8 — Test matrix

> Vitest. In a `/tmp` worktree set a dummy `DATABASE_URL` (memory note: vitest needs it for the prisma import). `next build` can't run in the worktree — verify via `tsc --noEmit` + vitest, gate the real build on Vercel.

**Unit — limits config (`lib/capacity/limits.ts`)**
- default thresholds 0.80/0.90 when env unset; global env override applied; per-provider override beats global; malformed env → falls back to default (no throw).

**Unit — counters (`lib/capacity/counters.ts`)**
- `incrUsage`/`readUsage` happy path; Redis throw → `incrUsage` no-op, `readUsage` returns 0 (fail-open); correct UTC month/day bucket key.

**Unit — collectors (`lib/capacity/collectors.ts`)** (mock prisma/redis)
- Resend SENT count uses status+provider+sentAt filter; S3 sum reads `Video.sizeBytes`; a throwing collector returns `used:null estimated:true` (never 0); `Promise.allSettled` isolates one failure.

**Unit — evaluate (`lib/capacity/evaluate.ts`) — BOUNDARY MATRIX (the critical edge cases):**
| used | limit | expected level |
|---|---|---|
| 79.9% | — | ok |
| 80.0% (exact) | — | **warn** |
| 89.9% | — | warn |
| 90.0% (exact) | — | **crit** |
| 100% (used===limit) | — | crit |
| >100% (over quota) | — | crit + "OVER" flag |
| used=null | — | **unknown** (NOT ok) |
| limit=0 / undefined | — | provider skipped (no divide-by-zero) |
- runway: with snapshots, positive slope → finite days; flat/negative slope → `null`; no snapshots → month-to-date extrapolation; absolute metric w/ <2 snapshots → `null`.

**Unit — email helpers (`lib/email/admin-alerts.ts`)** (mock `enqueueEmail`)
- digest builds one `enqueueEmail` per recipient with `health-digest:<window>:<recipient>` key; capacity uses `capacity:<day>:<recipient>`; empty findings → no send.

**Integration — outbox dedupe (real prisma test DB or in-memory mock of `enqueueEmail`):**
- same `messageKey` twice → `{deduped:true}`, exactly one EmailOutbox row, second call enqueues nothing (`lib/email/outbox.ts:82-114`).
- multi-recipient → N distinct rows.

**Integration — digest cron body (extracted as a testable fn):**
- only ERROR/CRITICAL, `resolvedAt:null`, `lastSeenAt>since` selected; 0 alerts → no email + heartbeat ok; thrown error → `recordAlert` ERROR + heartbeat error (cron itself never crashes the worker).

**Integration — capacity run (`runCapacityCheck`):**
- all-ok → no email, heartbeat ok; one crit → email sent with that provider named; collector failure → "visibility gap" line, run still completes; idempotent snapshot (second call same day = no dup row).

**Regression guard:** keep the existing TrialGate flaky-test note in mind (memory: a 16th-failure there is not a regression).

Target ≥80% coverage on the new `lib/capacity/*` and `lib/email/admin-alerts.ts` (per testing.md). TDD: write the boundary matrix RED first.

---

## Phase 9 — Build methodology: parallel agents + Codex review

**Parallel-agent build (independent slices, run concurrently):**
1. **Agent 1 — Feature A:** `lib/email/admin-alerts.ts` digest fn + P5 cron + registry/heartbeat entries + its tests.
2. **Agent 2 — Feature B plumbing:** `lib/capacity/{limits,counters,collectors,evaluate,run}.ts` + boundary tests.
3. **Agent 3 — instrumentation:** wire `incrUsage` into looter2 / tiktok-inspiration / post-for-me / openai chokepoints + header capture + tests.
4. **Agent 4 (opt) — schema+migration:** `UsageSnapshot` via Prisma MCP `migrate-dev`, and Phase 7 panel wiring.

Agents 1–3 share only `lib/capacity/limits.ts` + `lib/admin-recipients.ts` (build those first in P0 to avoid merge contention). Wiring the two crons into `worker/index.ts` is the single serialized merge point — do it last, once, to avoid conflicts in that file.

**Verification gate (every agent, before "done"):** `npm run lint`, `tsc --noEmit`, `npm test` for the touched files. Do NOT run `next build` in the worktree — gate it on Vercel.

**Codex review (xhigh effort per memory):** run `/code-review` (or the Codex rescue subagent at extra-high reasoning effort) on the full diff with focus on: (a) `recordAlert` purity untouched, (b) all new Redis/DB reads fail-open, (c) no divide-by-zero / null-as-zero in `evaluate`, (d) `messageKey` determinism + per-recipient suffix, (e) cron-lock TTL > worst-case runtime, (f) no worker imports leaked into the Next.js app. Address CRITICAL/HIGH before commit.

**Commit:** conventional commits, no auto-commit until the user asks (git-workflow.md). Strip the node_modules symlink before `git add` (worktree memory note). Suggested message: `feat(ops): admin email on system-health alerts + daily capacity early-warning`.

---

## Open questions (need a decision before/at P0)

1. **Recipients:** confirm comma-split `ADMIN_ALERT_EMAILS` (this plan's choice) vs. querying `User.adminRole === "ADMIN"`. Env list is simpler and avoids a per-user query; the latter needs the per-recipient `messageKey` suffix (already designed in).
2. **Digest cadence + severity:** confirm 10-min window and ERROR+CRITICAL only (WARN excluded). Want CRITICAL-only to additionally page immediately (sub-10-min) for faster response?
3. **`UsageSnapshot` table — in v1 or defer?** Needed for true multi-day runway slope; without it runway is a coarser month-to-date extrapolation and absolute metrics (DB/S3/Redis) get no runway until history exists.
4. **Real contracted limits per provider** (RapidAPI looter2 + tiktok-api23 tiers, Resend plan, PFM cap, OpenAI cap, Supabase/Redis tier bytes) — needed to turn raw counts into accurate "% of limit". Defaults are placeholders.
5. **Is the live DB still Supabase Postgres?** `schema.prisma` uses generic `DATABASE_URL`/`DIRECT_URL`; confirm host before trusting Supabase tier limits.
6. **"All-clear" email** when open ERROR/CRITICAL returns to 0 — include (cheap, same digest cron) or skip?
