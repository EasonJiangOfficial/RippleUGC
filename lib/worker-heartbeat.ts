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
  | "creator-performance-emails"
  | "post-milestone-emails"
  | "auto-pay-cycles"
  | "payday-view-refresh"
  | "sapient-poll-sweep"
  | "stripe-connect-payouts"
  | "referral-withdrawal-reconcile";

export interface ServiceHeartbeat {
  service: ServiceName;
  status: "ok" | "error" | "running";
  lastRunAt: string;          // ISO timestamp
  lastDurationMs?: number;
  message?: string;           // e.g. "Synced 42 posts" or error details
  nextRunAt?: string;         // ISO timestamp (estimated)
}

export interface AllHeartbeats {
  services: Record<string, ServiceHeartbeat & { stale: boolean }>;
  workerStartedAt: string | null;
}

// Expected max intervals per service (ms) — if lastRunAt is older, mark stale
const STALE_THRESHOLDS: Record<ServiceName, number> = {
  "posting-bot":           6 * 60 * 60 * 1000,  // 6 hours (might not have jobs)
  "engagement-bot":        6 * 60 * 60 * 1000,
  "google-drive-watcher":  10 * 60 * 1000,       // 10 min (polls every 2 min)
  "inspiration-scraper":   25 * 60 * 60 * 1000,  // 25 hours (runs daily)
  "inspiration-reconciler": 25 * 60 * 60 * 1000, // 25 hours (runs daily)
  "refresh-orchestrator":  25 * 60 * 60 * 1000,  // 25 hours (unified daily refresh)
  "auto-refresh-views":    25 * 60 * 60 * 1000,  // 25 hours (legacy mirror during transition)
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
  "va-trend-alerts":  25 * 60 * 60 * 1000,
  // Weekly performance check-in emails — runs daily at 06:15 UTC.
  "creator-performance-emails": 25 * 60 * 60 * 1000,
  // Post view-milestone congrats emails — runs daily at 06:45 UTC.
  "post-milestone-emails": 25 * 60 * 60 * 1000,
  // Auto pay-cycle creation — runs daily at 05:15 UTC.
  "auto-pay-cycles":       25 * 60 * 60 * 1000,
  // Payday-morning view refresh — runs daily at 07:00 UTC.
  "payday-view-refresh":   25 * 60 * 60 * 1000,
  // Sapient scan poll-sweep — every 10 min; allow 25 min before stale.
  "sapient-poll-sweep":    25 * 60 * 1000,
  // Stripe Connect funding/transfer reconciliation — hourly.
  "stripe-connect-payouts": 2 * 60 * 60 * 1000,
  "referral-withdrawal-reconcile": 2 * 60 * 60 * 1000,
};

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
