/**
 * Worker heartbeat system — workers write status to Redis,
 * the admin panel reads it to show service health.
 *
 * Each service writes a JSON blob under a Redis hash key.
 * The hash expires after 48h so stale data auto-cleans if
 * the worker is down for an extended period.
 */
import IORedis from "ioredis";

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
  | "creator-trend-alerts"
  | "editor-trend-alerts"
  | "va-trend-alerts"
  | "campaign-pace-alerts"
  | "creator-performance-emails"
  | "post-milestone-emails"
  | "editor-job-digest"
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
  | "escrow-wise-reconcile";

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
  "posting-bot":           6 * 60 * 60 * 1000,  // 6 hours (might not have jobs)
  "engagement-bot":        6 * 60 * 60 * 1000,
  "google-drive-watcher":  10 * 60 * 1000,       // 10 min (polls every 2 min)
  // Stray-creator inspiration rotation — day-gated (once per UTC day) behind
  // `withCronLock("inspiration-rotation")` across replicas, with hourly
  // catch-up ticks. Same once/24h + cross-replica-lock shape as
  // va-trend-alerts below, so it takes that finding's widened 3h margin
  // instead of the 1h a fresh 25h threshold would leave.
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
  // Creator trend alerts — runs daily at 05:30 UTC.
  "creator-trend-alerts":  25 * 60 * 60 * 1000,
  "editor-trend-alerts":  25 * 60 * 60 * 1000,
  // health-sweep finding 4: va-trend-alerts fires ONCE/24h (cron "0 6 * * *"),
  // and unlike the other once-daily crons in this table this one is gated
  // behind safeWithCronLock across 3 replicas racing the SAME tick — a 25h
  // threshold left only a 1h margin over its exact 24h cadence, so ordinary
  // node-cron drift / a replica restart right after a run / lock contention
  // on a given day tripped a false CRITICAL "worker down" (measured oc 92)
  // even though the process was fine and just ran a bit later that day.
  // Widened to a 3h margin (still catches a genuine 1+ day outage promptly).
  // Scoped to va-trend-alerts ONLY per the health-sweep finding — the other
  // once-daily crons above share the same tight-margin shape and were NOT
  // touched (out of this fix's scope; flagged as a follow-up concern).
  "va-trend-alerts":  27 * 60 * 60 * 1000,
  // Campaign pace/under-delivery alerts — runs daily at 06:31 UTC, same
  // once/24h + safeWithCronLock-across-replicas shape as va-trend-alerts
  // above, so it inherits the same widened 3h margin from day one rather
  // than reintroducing the tight-margin false-CRITICAL bug that finding
  // fixed (a fresh 25h threshold would leave only ~1h of slack again).
  "campaign-pace-alerts": 27 * 60 * 60 * 1000,
  // Weekly performance check-in emails — runs daily at 06:15 UTC.
  "creator-performance-emails": 25 * 60 * 60 * 1000,
  // Post view-milestone congrats emails — runs daily at 06:45 UTC.
  "post-milestone-emails": 25 * 60 * 60 * 1000,
  // Editing-marketplace "new jobs waiting" digest — every 4h on the hour
  // (DIGEST_INTERVAL_MS in worker/editor-job-digest.ts). 5h, not 4h+epsilon:
  // the once-daily crons above learned the hard way that a tight margin turns
  // an ordinary late run into a false CRITICAL "worker down".
  "editor-job-digest": 5 * 60 * 60 * 1000,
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
      lazyConnect: true,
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
    return JSON.parse(value) as ServiceHeartbeat;
  } catch {
    // Corrupted entry — treat as "no heartbeat".
    return null;
  }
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
      const parsed: ServiceHeartbeat = JSON.parse(value);
      const age = now - new Date(parsed.lastRunAt).getTime();
      const threshold = STALE_THRESHOLDS[parsed.service] ?? 25 * 60 * 60 * 1000;
      services[key] = { ...parsed, stale: age > threshold };
    } catch {
      // Skip corrupted entries
    }
  }

  return { services, workerStartedAt };
}
