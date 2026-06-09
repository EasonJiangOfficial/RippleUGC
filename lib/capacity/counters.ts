/**
 * Generic self-metering usage counters for providers that expose NO usage API.
 *
 * Cloned from the proven pattern in lib/inspiration/asr-budget.ts: a Redis
 * counter keyed by a UTC time-bucket, fail-open on every Redis error so a blip
 * can never break the hot path we instrument (scraping / publishing /
 * embedding).
 *
 * Granularity is chosen by `period`:
 *   - "month" → key `usage:<id>:<YYYY-MM>`  (RapidAPI / PFM / OpenAI monthly quotas)
 *   - "day"   → key `usage:<id>:<YYYY-MM-DD>` (per-day metering)
 *
 * Keys auto-expire so stale buckets self-clean:
 *   - month buckets: 45 days (outlives the month + review grace)
 *   - day buckets:   48 hours (mirrors asr-budget)
 *
 * Contract (mirrors asr-budget exactly):
 *   - incrUsage: best-effort INCRBY + EXPIRE; a Redis error is swallowed (no-op).
 *     NEVER throws — the caller is on a hot path.
 *   - readUsage: GET ?? 0; a Redis error returns 0 (fail-open). NOTE the read
 *     side deliberately CANNOT distinguish "0 calls" from "Redis down" — the
 *     collector layer (lib/capacity/collectors.ts) is responsible for turning an
 *     unreadable metric into `null`/unknown so we never emit a false all-clear.
 */
import { getPublisher } from "@/lib/redis-pubsub";

const MONTH_EXPIRY_SECONDS = 45 * 24 * 60 * 60;
const DAY_EXPIRY_SECONDS = 48 * 60 * 60;

export type CounterPeriod = "month" | "day";

/** UTC bucket suffix for a period. month → YYYY-MM, day → YYYY-MM-DD. */
export function bucket(period: CounterPeriod, now: Date = new Date()): string {
  const iso = now.toISOString();
  return period === "month" ? iso.slice(0, 7) : iso.slice(0, 10);
}

/** The Redis key a counter lives under. Exported for tests + the collector. */
export function usageKey(
  id: string,
  period: CounterPeriod,
  now: Date = new Date(),
): string {
  return `usage:${id}:${bucket(period, now)}`;
}

/**
 * Increment the usage counter for `id` by `by` (default 1). Best-effort and
 * fail-open: a Redis outage is logged and swallowed so the instrumented hot
 * path is never affected.
 *
 * `by <= 0` is a no-op (don't write negative/zero deltas).
 */
export async function incrUsage(
  id: string,
  by = 1,
  period: CounterPeriod = "month",
): Promise<void> {
  if (!Number.isFinite(by) || by <= 0) return;

  let redis: ReturnType<typeof getPublisher>;
  try {
    redis = getPublisher();
  } catch (err) {
    console.warn(
      `[capacity/counters] Redis unavailable for incr ${id} — skipping:`,
      err instanceof Error ? err.message : String(err),
    );
    return;
  }

  const key = usageKey(id, period);
  const expiry =
    period === "month" ? MONTH_EXPIRY_SECONDS : DAY_EXPIRY_SECONDS;
  try {
    await redis.incrby(key, Math.round(by));
    // Refresh TTL on every write so an active counter never expires mid-period.
    await redis.expire(key, expiry);
  } catch (err) {
    console.warn(
      `[capacity/counters] incr failed for ${id} — counter under-reports this run:`,
      err instanceof Error ? err.message : String(err),
    );
  }
}

/**
 * Read the current usage counter for `id` in the current period. Fail-open:
 * returns 0 on any Redis error.
 *
 * IMPORTANT: a 0 from this fn is ambiguous (no calls vs Redis down). The
 * collector wraps this in its own error handling and surfaces an unreadable
 * Redis as `null` (unknown) — never a false 0/ok.
 */
export async function readUsage(
  id: string,
  period: CounterPeriod = "month",
  now: Date = new Date(),
): Promise<number> {
  let redis: ReturnType<typeof getPublisher>;
  try {
    redis = getPublisher();
  } catch {
    return 0;
  }
  try {
    const raw = await redis.get(usageKey(id, period, now));
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  } catch {
    return 0;
  }
}

/**
 * Read a counter but THROW on a Redis failure so the collector can distinguish
 * "0 calls" from "couldn't read". Use this from collectors that must degrade an
 * unreadable metric to `null` rather than a false 0.
 */
export async function readUsageStrict(
  id: string,
  period: CounterPeriod = "month",
  now: Date = new Date(),
): Promise<number> {
  const redis = getPublisher();
  const raw = await redis.get(usageKey(id, period, now));
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}
