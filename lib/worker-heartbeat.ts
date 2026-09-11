/**
 * Worker heartbeat system — workers write status to Redis,
 * the admin panel reads it to show service health.
 *
 * Each service writes a JSON blob under a Redis hash key.
 * The hash expires after 48h so stale data auto-cleans if
 * the worker is down for an extended period.
 */
import IORedis from "ioredis";
import { getKeyPrefix } from "@/lib/redis-namespace";

const HEARTBEAT_KEY = "worker:heartbeats";
const HEARTBEAT_TTL_SECONDS = 48 * 60 * 60; // 48 hours

// Services that report heartbeats
export type ServiceName =
  | "posting-bot"
  | "engagement-bot"
  | "google-drive-watcher"
  | "inspiration-scraper"
  | "inspiration-reconciler"
  | "refresh-orchestrator"
  | "auto-refresh-views"
  | "token-refresh"
  | "alert-cleanup"
  | "stripe-reconciliation"
  | "popular-creator-metric-refresh"
  | "health-alert-digest"
  | "capacity-check"
  | "swello-account-sync"
  | "runtime-capacity-scheduler"
  | "runtime-capacity-inspiration"
  | "heartbeat-monitor-scheduler"
  | "heartbeat-monitor-inspiration"
  | "heartbeat-monitor-vercel"
  | "creator-trend-alerts"
  | "editor-trend-alerts"
  | "campaign-pace-alerts"
  | "creator-performance-emails"
  | "post-milestone-emails"
  | "auto-pay-cycles"
  | "maturity-settlement-sweep"
  | "payday-view-refresh"
  | "sapient-poll-sweep"
  | "stripe-connect-payouts"
  | "wise-batch-payouts"
  | "referral-withdrawal-reconcile"
  | "escrow-reconcile"
  | "escrow-deposit-release"
  | "escrow-disburse"
  | "escrow-wise-reconcile"
  | "clip-retention-sweep"
  // The two daily MONEY crons. They ran with a console digest line and an
  // ERROR alert and nothing else, so "the role never booted" and "it ran and
  // found nothing to do" were indistinguishable — and on ~29 days of every 30
  // both of them legitimately write nothing, which is exactly the state a
  // silent outage imitates. See worker/index.ts.
  | "credit-cycle-rollover"
  | "boosted-campaign-charges"
  // The THIRD money cron, and the one nobody decided (QA G8).
  // `sweepEditRequestTimeouts` REFUNDS CREDITS to creators whose edit nobody
  // claimed. It had no heartbeat and no ServiceName, so a housekeeping replica
  // that never booted was indistinguishable from a quiet five minutes — and
  // the creator is simply 4 credits short with nothing told to anyone.
  | "edit-request-timeout-sweep"
  // ── The Swello outbox pair (2026-09-10) ───────────────────────────────────
  // `swello-intent-recovery` IS THE OUTBOX FOR MONEY ALREADY DEBITED: it walks
  // authorized-but-unconfirmed Swello intents a durable page at a time and
  // finishes them. `swello-status-sync` is the observation lane that learns
  // what the provider actually did with a post. Both were registered with a
  // bare `void fn().catch(console.error)` — no heartbeat, no ServiceName, and
  // (in worker/index.ts) no `safeWithCronLock`, so nothing on the outside of
  // the process could tell "the replica never booted" from "there was nothing
  // to recover". That is the SAME ruling `edit-request-timeout-sweep` above
  // records: a rejected tick is a tick that RAN and lost the lock; a role that
  // never booted rejects nothing, logs nothing and alerts nothing. The one
  // difference is that these two were even quieter — their callee-side
  // `withCronLock` never even reached the cron site's `.catch`.
  | "swello-intent-recovery"
  | "swello-status-sync";

export interface ServiceHeartbeat {
  service: ServiceName;
  status: "ok" | "error" | "running";
  lastRunAt: string;          // ISO timestamp
  lastDurationMs?: number;
  message?: string;           // e.g. "Synced 42 posts" or error details
  nextRunAt?: string;         // ISO timestamp (estimated)
  /**
   * Same-day consecutive-error counter (inspiration-fix FIX 4 — see
   * lib/inspiration-error-retry.ts). Written by `inspiration-scraper` only:
   * 0/absent on a successful write, incremented on each same-day error write.
   * Every other service ignores this field.
   */
  errorRetryCount?: number;
}

export interface AllHeartbeats {
  services: Record<string, ServiceHeartbeat & { stale: boolean }>;
  workerStartedAt: string | null;
}

// Expected max intervals per service (ms) — if lastRunAt is older, mark stale.
// Exported so lib/worker/__tests__/worker-roles.test.ts can assert every
// service key has a HEARTBEAT_OWNER (env-gated WORKER_ROLES coverage invariant).
export const STALE_THRESHOLDS: Record<ServiceName, number> = {
  "heartbeat-monitor-scheduler": 45 * 60 * 1000,
  "heartbeat-monitor-inspiration": 45 * 60 * 1000,
  "heartbeat-monitor-vercel": 45 * 60 * 1000,
  "posting-bot":           6 * 60 * 60 * 1000,  // 6 hours (might not have jobs)
  "engagement-bot":        6 * 60 * 60 * 1000,
  "google-drive-watcher":  10 * 60 * 1000,       // 10 min (polls every 2 min)
  // Stray-creator inspiration rotation — day-gated (once per UTC day) behind
  // `withCronLock("inspiration-rotation")` across replicas, with hourly
  // catch-up ticks. Same once/24h + cross-replica-lock shape as
  // the campaign-pace-alerts entry below, so it takes that same widened 3h
  // margin instead of the 1h a fresh 25h threshold would leave.
  "inspiration-scraper":   27 * 60 * 60 * 1000,  // 27 hours (daily + 3h slack)
  "inspiration-reconciler": 25 * 60 * 60 * 1000, // 25 hours (runs daily)
  // Umbrella liveness marker for the hourly refresh crons. This used to move
  // once per UTC DAY at the end of a 49-minute combined body, so a 25h
  // threshold was the only value that worked — and it meant a dead enrich
  // worker went unnoticed for a day. The lane split now stamps this on EVERY
  // hourly tick INCLUDING skips, specifically so a stale one means "the cron
  // is not firing"; a 25h threshold would leave that observability win
  // unrealized in the alerting path. 3h = the hourly cadence plus two missed
  // ticks of slack, which covers a Railway redeploy straddling the top of the
  // hour and cron-lock contention without reintroducing the tight-margin
  // false-CRITICAL bug the health-sweep finding below documents.
  "refresh-orchestrator":  3 * 60 * 60 * 1000,   // 3 hours (hourly liveness stamp)
  // All-user daily view sync — its OWN lane now, not a legacy mirror. Written
  // at the END of the run, and that run is budgeted per eligible user up to a
  // 4h ceiling (+15m lock slack). Consecutive lastRunAt values can therefore
  // sit 24h + (today's duration − yesterday's duration) apart, so a 25h
  // threshold would fire a false CRITICAL the first time a fast day is
  // followed by a long one. 30h = 24h cadence + the 4h15m worst-case run +
  // ~1h45m for hourly catch-up granularity and drift.
  "auto-refresh-views":    30 * 60 * 60 * 1000,  // 30 hours (daily + worst-case run)
  "token-refresh":         25 * 60 * 60 * 1000,  // 25 hours (runs daily)
  "alert-cleanup":         25 * 60 * 60 * 1000,  // 25 hours (runs daily)
  "stripe-reconciliation": 25 * 60 * 60 * 1000,  // 25 hours (runs daily)
  // Tiered metric refresh — runs daily at 06:00 UTC, picks videos whose
  // lastMetricSyncAt is older than their tier interval, capped per run.
  // Stale threshold mirrors the other daily crons.
  "popular-creator-metric-refresh": 25 * 60 * 60 * 1000,
  // System-health alert digest — runs every 10 min; allow 20 min before stale.
  "health-alert-digest":   20 * 60 * 1000,
  // Provider capacity check — runs daily at 07:00 UTC.
  "capacity-check":        25 * 60 * 60 * 1000,
  "swello-account-sync": 15 * 60 * 1000,
  "runtime-capacity-scheduler": 15 * 60 * 1000,
  "runtime-capacity-inspiration": 15 * 60 * 1000,
  // Creator trend alerts — runs daily at 05:30 UTC.
  "creator-trend-alerts":  25 * 60 * 60 * 1000,
  "editor-trend-alerts":  25 * 60 * 60 * 1000,
  // TOMBSTONE (2026-08-08): "va-trend-alerts" was here with a 27h threshold.
  // Health-sweep finding 4 had widened it from 25h because that once/24h cron
  // was gated behind safeWithCronLock across 3 replicas racing the SAME tick
  // and a 1h margin tripped false CRITICALs. The cron evaluated the four
  // WarmupTask-derived VaTrendAlert types and went with the in-app warmup
  // product; its ServiceName is removed so nothing alerts on a heartbeat no
  // process writes any more. THE 3h-MARGIN LESSON STILL APPLIES to every
  // once-daily + cross-replica-locked cron below — do not narrow them to 25h.
  // Campaign pace/under-delivery alerts — runs daily at 06:31 UTC, the same
  // once/24h + safeWithCronLock-across-replicas shape, so it inherits that
  // widened 3h margin from day one rather than reintroducing the tight-margin
  // false-CRITICAL bug that finding fixed (a fresh 25h threshold would leave
  // only ~1h of slack again).
  "campaign-pace-alerts": 27 * 60 * 60 * 1000,
  // Weekly performance check-in emails — runs daily at 06:15 UTC.
  "creator-performance-emails": 25 * 60 * 60 * 1000,
  // Post view-milestone congrats emails — runs daily at 06:45 UTC.
  "post-milestone-emails": 25 * 60 * 60 * 1000,
  // TOMBSTONE (2026-08-14): "editor-job-digest" was here (4h digest cron).
  // Replaced by worker/editor-job-notify.ts, a 5-minute cron that — like its
  // sibling 5-minute housekeeping sweeps (editor-pool-mint,
  // edit-request-timeout-sweep) — did not call `heartbeat()` at all, on the
  // reasoning that `safeWithCronLock` already logs + alerts a rejected tick.
  // ⚠️ THAT REASONING WAS OVERTURNED (2026-09-06, QA G8) for
  // `edit-request-timeout-sweep`, which now has its own entry at the bottom of
  // this map: a rejected tick is a tick that RAN and lost the lock. A role
  // that never booted rejects nothing, logs nothing and alerts nothing, and
  // that sweep is the one that gives creators their credits back.
  // Auto pay-cycle creation — runs daily at 05:15 UTC.
  "auto-pay-cycles":       25 * 60 * 60 * 1000,
  // Cycle payout maturity window settlement sweep (pay stack 3) — runs daily
  // at 05:20 UTC. Stale threshold mirrors the other once-daily crons.
  "maturity-settlement-sweep": 25 * 60 * 60 * 1000,
  // Payday-morning view refresh — runs daily at 07:00 UTC.
  "payday-view-refresh":   25 * 60 * 60 * 1000,
  // Sapient scan poll-sweep — every 10 min; allow 25 min before stale.
  "sapient-poll-sweep":    25 * 60 * 1000,
  // Stripe Connect funding/transfer reconciliation — hourly.
  "stripe-connect-payouts": 2 * 60 * 60 * 1000,
  // Wise batch payout + reconcile ticks — hourly.
  "wise-batch-payouts": 2 * 60 * 60 * 1000,
  "referral-withdrawal-reconcile": 2 * 60 * 60 * 1000,
  // Escrow epic (U7) — daily reconciliation (worker/escrow-reconcile.ts),
  // runs at 03:00 UTC. Stale threshold mirrors the other once-daily crons.
  "escrow-reconcile": 25 * 60 * 60 * 1000,
  // Escrow deposit release (scope addition, U7 round 2) — hourly, minute 15.
  "escrow-deposit-release": 2 * 60 * 60 * 1000,
  // Escrow disbursement tick (U4, registered by U7) — every 5 min.
  "escrow-disburse": 20 * 60 * 1000,
  // Escrow Wise ambiguous-payout reconcile (U4, registered by U7) — every 30 min.
  "escrow-wise-reconcile": 90 * 60 * 1000,
  // Raw-clip + edit-asset S3 retention sweep — hourly, minute 0, behind
  // safeWithCronLock("clip-retention-sweep") across replicas. 3h = the hourly
  // cadence plus two missed ticks, matching refresh-orchestrator's margin so a
  // Railway redeploy straddling the top of the hour is not a false CRITICAL.
  // This one is DESTRUCTIVE, so a stale heartbeat is the only signal that
  // bytes have stopped being reclaimed — do not widen it further.
  "clip-retention-sweep": 3 * 60 * 60 * 1000,
  // The daily money crons — 03:00 and 03:20 UTC, both once/24h behind
  // `safeWithCronLock` across replicas. That is the same shape as
  // campaign-pace-alerts, so they take the same widened 3h margin from day one
  // rather than the 25h that left ~1h of slack and tripped the false CRITICALs
  // health-sweep finding 4 fixed. Do not narrow these to 25h.
  "credit-cycle-rollover": 27 * 60 * 60 * 1000,
  "boosted-campaign-charges": 27 * 60 * 60 * 1000,
  // The edit-request refund sweep — every 5 min behind
  // `safeWithCronLock("edit-request-timeout-sweep")`. 30 min = the 5-minute
  // cadence plus five missed ticks, which covers a Railway redeploy and lock
  // contention across replicas without letting a dead refund sweep sit unseen
  // for hours. See the TOMBSTONE note below: the old ruling was that a
  // 5-minute housekeeping sweep needs no entry because `safeWithCronLock`
  // alerts a rejected tick — that reasoning only covers a tick that RAN and
  // lost the lock, never a role that never booted at all.
  "edit-request-timeout-sweep": 30 * 60 * 1000,
  // ── The Swello outbox pair (2026-09-10) ───────────────────────────────────
  //
  // THE OUTBOX FOR MONEY ALREADY DEBITED — `*/2 * * * *` under the `publish`
  // role (worker/index.ts), one durable page of authorized-but-unconfirmed
  // intents per tick. Derivation, term by term:
  //   ·  2 min — the cadence itself.
  //   ·  8 min — four missed ticks. Cross-replica lock contention (three
  //              replicas race every tick and only the winner runs) and the
  //              CPU starvation that has cost this repo whole test runs. This
  //              is the same class of slack `edit-request-timeout-sweep`
  //              above buys with five missed ticks on a 5-minute cadence.
  //   ·  5 min — one Railway redeploy of the publish service: the old replica
  //              drains and the new one boots Prisma + BullMQ + its Redis
  //              clients before its first tick. ⚠️ BUDGETED, NOT MEASURED —
  //              no redeploy was timed for this entry.
  //   = 15 min.
  // Two cross-checks, both of which land on 15: `checkHeartbeatStaleness` is
  // itself a 15-minute cron (worker/index.ts:4333 registers `*/15 * * * *` ->
  // `runHeartbeatMonitor` -> lib/alerts/heartbeat-monitor.ts:25), so anything
  // tighter than its own scan cadence cannot buy a full extra scan
  // of detection latency while it doubles the false-CRITICAL surface — the
  // tight-margin trap health-sweep finding 4 fixed (see the TOMBSTONE above).
  // And it sits deliberately ABOVE `CRON_REGISTRY["swello-intent-recovery"]`'s
  // 12-minute `maxGapMs`: those two are an escalation ladder, not a
  // contradiction — cron-observations flags a late tick first, this flags a
  // role that is not there at all. Do not narrow it to the cadence.
  "swello-intent-recovery": 15 * 60 * 1000,
  // The observation lane — `*/15 * * * *` under `housekeeping`, bounded to six
  // provider GETs and a ~10 s budget per tick. Derivation:
  //   · 15 min — the cadence itself.
  //   · 30 min — two missed ticks, covering a Railway housekeeping redeploy
  //              that straddles a quarter-hour boundary plus cross-replica
  //              lock contention.
  //   = 45 min, which is exactly what the `heartbeat-monitor-*` entries at the
  //     top of this map already carry — they are the OTHER 15-minute crons
  //     (worker/index.ts:4333) — and exactly
  //     `CRON_REGISTRY["swello-status-sync"]`'s 2,700,000 ms.
  // Do NOT widen it because the feature is off: the tick writes a heartbeat
  // whether or not the Swello kill switch (`SiteSettings.swelloEnabled`) is on,
  // so the only thing that can make this stale is the role not ticking at all.
  // (Was `SWELLO_STATUS_SYNC_ENABLED` until 2026-09-11; same reasoning.)
  "swello-status-sync": 45 * 60 * 1000,
};

/**
 * health-sweep finding 4 (idle-heartbeat false CRITICAL): `posting-bot`'s
 * heartbeat used to be written ONLY from BullMQ `completed`/`failed`
 * handlers — activity-only. A naturally quiet publish queue (zero due posts
 * for hours) let the heartbeat go stale past its 6h threshold and fired a
 * false CRITICAL "worker may be down" even though the process was healthy.
 *
 * The fix (wired in worker/index.ts's scheduled-overdue-recovery cron, which
 * ticks every 60s regardless of whether any post is due) also writes an
 * "alive" heartbeat from that MAIN LOOP tick. `shouldWriteIdleHeartbeat`
 * throttles those writes to at most once per `IDLE_HEARTBEAT_INTERVAL_MS` —
 * comfortably inside any service's staleness threshold (6h for posting-bot)
 * — so a 60s-cadence loop doesn't hammer Redis on every tick.
 *
 * Pulled out as a pure, unit-testable helper because worker/index.ts itself
 * can't be imported in tests (it has cron/BullMQ/Redis side effects at
 * import time — see lib/posts/__tests__/recover-scheduled.test.ts's "worker
 * too-early timing boundary" for the same constraint).
 */
export const IDLE_HEARTBEAT_INTERVAL_MS = 10 * 60 * 1000;

/**
 * True iff an idle main-loop tick at `now` should write an "alive" heartbeat,
 * given `lastWriteAt` (the epoch ms of the last idle-heartbeat write, 0 if
 * never written). PURE — no IO, no Date.now() call, so callers control time.
 */
export function shouldWriteIdleHeartbeat(lastWriteAt: number, now: number): boolean {
  return now - lastWriteAt >= IDLE_HEARTBEAT_INTERVAL_MS;
}

let redisClient: IORedis | null = null;

function getRedis(): IORedis {
  if (!redisClient) {
    const url = process.env.REDIS_URL || "redis://localhost:6379";
    const parsed = new URL(url);
    redisClient = new IORedis({
      host: parsed.hostname,
      port: Number(parsed.port) || 6379,
      password: parsed.password || undefined,
      tls: parsed.protocol === "rediss:" ? {} : undefined,
      maxRetriesPerRequest: 3,
      // Retries cannot detect a live socket that never answers a command.
      // The monitor must finish (or fail) even during that Redis outage.
      commandTimeout: 5_000,
      lazyConnect: true,
      // Namespaced per environment (lib/redis-namespace.ts): a laptop must
      // never read or write PRODUCTION's keys. Production keeps `""` — the key
      // names it has today — so nothing live is renamed or orphaned.
      keyPrefix: getKeyPrefix(),
    });
  }
  return redisClient;
}

/** Write a heartbeat for a service (called by the worker). */
export async function writeHeartbeat(hb: ServiceHeartbeat): Promise<void> {
  const redis = getRedis();
  await redis.hset(HEARTBEAT_KEY, hb.service, JSON.stringify(hb));
  // Refresh TTL on every write so the hash stays alive while the worker is running
  await redis.expire(HEARTBEAT_KEY, HEARTBEAT_TTL_SECONDS);
}

/** Record when the worker process started. */
export async function writeWorkerStarted(): Promise<void> {
  const redis = getRedis();
  await redis.hset(HEARTBEAT_KEY, "__workerStartedAt", new Date().toISOString());
  await redis.expire(HEARTBEAT_KEY, HEARTBEAT_TTL_SECONDS);
}

/**
 * Read a single service's heartbeat, or `null` if it has never written one /
 * the stored value is corrupt. Cheaper than `readAllHeartbeats` (one `HGET`
 * vs `HGETALL`) for callers that only need one service — e.g. the
 * auto-refresh-views cron checking whether today's run already completed so it
 * can catch up a missed target-hour tick. A genuine Redis connection error
 * propagates to the caller (which decides how to degrade).
 */
export async function readHeartbeat(
  service: ServiceName,
): Promise<ServiceHeartbeat | null> {
  const redis = getRedis();
  const value = await redis.hget(HEARTBEAT_KEY, service);
  if (!value) return null;
  try {
    return normalizeLegacyAutoRefresh(service, JSON.parse(value) as ServiceHeartbeat);
  } catch {
    // Corrupted entry — treat as "no heartbeat".
    return null;
  }
}

/** Legacy completed passes stored partial failures as ok. Interpret only the
 * exact known serializer on this service; never change Redis or the daily gate. */
function normalizeLegacyAutoRefresh(key: string, hb: ServiceHeartbeat): ServiceHeartbeat {
  if (key === "auto-refresh-views" && hb?.service === key && hb.status === "ok" &&
      typeof hb.message === "string" &&
      /^\d+ users, \d+ posts synced, [1-9]\d* errors$/.test(hb.message)) {
    return { ...hb, status: "error" };
  }
  return hb;
}

/** Read all heartbeats (called by the admin API). */
export async function readAllHeartbeats(): Promise<AllHeartbeats> {
  const redis = getRedis();
  const all = await redis.hgetall(HEARTBEAT_KEY);

  const workerStartedAt = all.__workerStartedAt ?? null;
  delete all.__workerStartedAt;

  const now = Date.now();
  const services: Record<string, ServiceHeartbeat & { stale: boolean }> = {};

  for (const [key, value] of Object.entries(all)) {
    try {
      const parsed = normalizeLegacyAutoRefresh(key, JSON.parse(value) as ServiceHeartbeat);
      const age = now - new Date(parsed.lastRunAt).getTime();
      const threshold = STALE_THRESHOLDS[parsed.service] ?? 25 * 60 * 60 * 1000;
      services[key] = { ...parsed, stale: age > threshold };
    } catch {
      // Skip corrupted entries
    }
  }

  return { services, workerStartedAt };
}

// ─── "Is the worker alive?" ─────────────────────────────────────────────────
//
// `workerStartedAt` is written ONCE, at boot (`writeWorkerStarted`). It proves
// the process started; it proves nothing about whether it is still running.
// A boot stamp from three days ago on a crashed worker looks identical to one
// on a healthy worker, which is exactly the trap this helper exists to avoid.
//
// The honest liveness signal is the MOST RECENT heartbeat from ANY service,
// because every worker role writes one on a short cadence:
//   · publish      — `posting-bot` idle stamp, at most every 10 min from the
//                    60 s scheduled-overdue-recovery tick (IDLE_HEARTBEAT_INTERVAL_MS)
//   · housekeeping — `escrow-disburse` (5 min), `health-alert-digest` (10 min),
//                    `sapient-poll-sweep` (10 min)
//   · enrich       — `refresh-orchestrator` stamps EVERY hourly tick, skips included
//
// WHAT IT PROVES: some worker replica executed a scheduled tick recently.
// WHAT IT DOES NOT PROVE: that EVERY replica/role is up. A dead `enrich`
// service is invisible here while `housekeeping` keeps stamping — that is what
// the per-service `stale` flags and the staleness alerting are for.

/** A heartbeat newer than this means a worker tick ran recently. */
export const WORKER_LIVE_WINDOW_MS = 15 * 60 * 1000;
/** Older than this and no role's short-cadence cron is firing at all. */
export const WORKER_QUIET_WINDOW_MS = 60 * 60 * 1000;

export type WorkerLivenessState =
  /** Never reported at all — not the same fact as "reported long ago". */
  | "never"
  | "alive"
  | "quiet"
  | "down";

export interface WorkerLiveness {
  state: WorkerLivenessState;
  /** ISO timestamp of the newest heartbeat across every service, or null. */
  lastSeenAt: string | null;
  /** Which service wrote that newest heartbeat. */
  lastSeenService: string | null;
  /** Age of `lastSeenAt` in ms, or null when nothing has ever been written. */
  ageMs: number | null;
  /** Boot stamp. Informational only — see the note above. */
  startedAt: string | null;
}

/**
 * PURE — no IO, no `Date.now()`; the caller supplies `now` so this is testable.
 */
export function summarizeWorkerLiveness(
  all: AllHeartbeats,
  now: number,
): WorkerLiveness {
  let lastSeenAt: string | null = null;
  let lastSeenService: string | null = null;
  let newest = -Infinity;

  for (const [name, hb] of Object.entries(all.services)) {
    const t = new Date(hb.lastRunAt).getTime();
    if (!Number.isFinite(t) || t <= newest) continue;
    newest = t;
    lastSeenAt = hb.lastRunAt;
    lastSeenService = name;
  }

  if (lastSeenAt === null) {
    return {
      state: "never",
      lastSeenAt: null,
      lastSeenService: null,
      ageMs: null,
      startedAt: all.workerStartedAt,
    };
  }

  const ageMs = now - newest;
  return {
    state:
      ageMs <= WORKER_LIVE_WINDOW_MS
        ? "alive"
        : ageMs <= WORKER_QUIET_WINDOW_MS
          ? "quiet"
          : "down",
    lastSeenAt,
    lastSeenService,
    ageMs,
    startedAt: all.workerStartedAt,
  };
}
