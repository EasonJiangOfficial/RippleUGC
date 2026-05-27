/**
 * Daily ASR (automated speech recognition) budget guard for Deepgram-backed
 * enrichment. Prevents a single bad day (e.g., a creator queue full of long
 * videos, or a stuck retry loop) from blowing through the month's Deepgram
 * quota in one batch.
 *
 * Mechanism
 * ─────────
 * A Redis counter keyed by UTC date tracks total transcribed minutes. Each
 * caller pre-declares how many minutes it intends to transcribe; if adding
 * them would push today's total over `DEEPGRAM_DAILY_MINUTES_LIMIT` (env,
 * default 500), the helper returns `false` and the caller skips the video.
 *
 * Why a sorted set vs. a plain counter
 * ────────────────────────────────────
 * The plan spec called for a sorted set so we keep a per-entry audit trail
 * (timestamp → minutes increment). Helpful when diagnosing "why did we hit
 * the cap at 11am?" — `ZRANGEBYSCORE` shows the burst.
 *
 * Fail-open semantics
 * ───────────────────
 * If Redis is unreachable or the env var is unset/zero, the guard returns
 * `true`. ASR budget is a cost guard, not a correctness guard — losing it to
 * a Redis blip is preferable to silently dropping every enrichment job.
 */
import { getPublisher } from "@/lib/redis-pubsub";

/** Env-configurable daily cap (in minutes). 500 min ≈ 8.3 hours of audio. */
const DEFAULT_DAILY_LIMIT_MINUTES = 500;

function dailyLimitMinutes(): number {
  const raw = Number(process.env.DEEPGRAM_DAILY_MINUTES_LIMIT);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_DAILY_LIMIT_MINUTES;
  return raw;
}

/** UTC YYYY-MM-DD bucket — Deepgram quota itself is UTC-aligned. */
function todayBucket(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** The Redis key the day's counter lives under. */
export function asrBudgetKey(now: Date = new Date()): string {
  return `inspiration:asr:minutes:${todayBucket(now)}`;
}

/**
 * Reserve `durationSec` worth of ASR minutes for today. Returns:
 *  - `true`  → caller is under budget; the minutes have been counted, proceed.
 *  - `false` → caller is over budget; do NOT transcribe (the counter is
 *              rolled back so a smaller follow-up call can still fit).
 *
 * `durationSec` ≤ 0 is treated as "don't know" and counted as 0 minutes —
 * the worker still gets to proceed (the per-call cost is bounded by
 * Deepgram's own response size limits).
 */
export async function assertWithinDailyAsrBudget(
  durationSec: number,
): Promise<boolean> {
  const limit = dailyLimitMinutes();
  if (limit <= 0) return true; // disabled

  const minutes = durationSec > 0 ? durationSec / 60 : 0;
  const key = asrBudgetKey();

  let redis: ReturnType<typeof getPublisher>;
  try {
    redis = getPublisher();
  } catch (err) {
    console.warn(
      "[asr-budget] Redis unavailable — failing open:",
      err instanceof Error ? err.message : String(err),
    );
    return true;
  }

  try {
    // Sorted set lets us audit when each increment happened. Member is a
    // unique-per-call token (ms timestamp + jittered random) so each
    // reservation is its own entry — never collapsed by ZADD's
    // "score-update-on-duplicate-member" semantics.
    const score = minutes;
    const member = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await redis.zadd(key, score, member);

    // Recompute today's total directly from the set — authoritative even if
    // a peer worker wrote since our `zadd`. Expire the key 48h after the day
    // ends so the audit trail outlives a slow Monday-morning review.
    await redis.expire(key, 48 * 60 * 60);
    const totals = await redis.zrange(key, 0, -1, "WITHSCORES");
    let totalMinutes = 0;
    for (let i = 1; i < totals.length; i += 2) {
      const n = Number(totals[i]);
      if (Number.isFinite(n)) totalMinutes += n;
    }

    if (totalMinutes > limit) {
      // Roll back this reservation so a smaller follow-up call (shorter
      // video) can still fit under the cap.
      await redis.zrem(key, member);
      return false;
    }
    return true;
  } catch (err) {
    console.warn(
      "[asr-budget] Redis error — failing open:",
      err instanceof Error ? err.message : String(err),
    );
    return true;
  }
}
