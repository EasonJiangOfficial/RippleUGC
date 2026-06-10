/**
 * Daily ASR (automated speech recognition) budget guard for Groq-backed
 * transcription. Prevents a single bad day (e.g., a creator queue full of
 * long videos, or a stuck retry loop) from blowing through the month's ASR
 * budget in one batch.
 *
 * Mechanism
 * ─────────
 * A Redis counter keyed by UTC date tracks total transcribed minutes. Each
 * caller pre-declares how many minutes it intends to transcribe; if adding
 * them would push today's total over `ASR_DAILY_MINUTES_LIMIT` (env, default
 * 500 — the legacy `DEEPGRAM_DAILY_MINUTES_LIMIT` name is still honored when
 * the new one is unset), the helper returns `false` and the caller skips the
 * video.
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

/**
 * Resolve the daily minutes cap: prefer `ASR_DAILY_MINUTES_LIMIT`; fall back
 * to the legacy `DEEPGRAM_DAILY_MINUTES_LIMIT` name (kept working so existing
 * deployments don't lose their cap on upgrade), then to the built-in default.
 */
/** A positive finite number from an env string, else null. */
function parsePositive(v: string | undefined): number | null {
  if (v === undefined || v.trim() === "") return null;
  const n = Number(v.trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}

function dailyLimitMinutes(): number {
  // Each env is parsed INDEPENDENTLY: a non-empty but invalid primary must
  // fall through to the legacy env (then the default) — the capacity
  // watcher's providerLimits resolves the same way, and the two must never
  // disagree on the day's cap (Bugbot, PR #312).
  return (
    parsePositive(process.env.ASR_DAILY_MINUTES_LIMIT) ??
    parsePositive(process.env.DEEPGRAM_DAILY_MINUTES_LIMIT) ??
    DEFAULT_DAILY_LIMIT_MINUTES
  );
}

/** UTC YYYY-MM-DD bucket — matches the capacity watcher's per-day window. */
function todayBucket(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** The Redis key the day's counter lives under. */
export function asrBudgetKey(now: Date = new Date()): string {
  return `inspiration:asr:minutes:${todayBucket(now)}`;
}

/** A budget reservation: `allowed` + a `release()` to refund it. */
export interface AsrBudgetReservation {
  allowed: boolean;
  /**
   * Refund this reservation (zrem its audit entry) — for callers whose
   * downstream transcription FAILED after reserving, so the failed attempt
   * doesn't eat the day's budget. Releasing a disabled/failed-open or
   * already-rolled-back reservation is a safe no-op.
   */
  release: () => Promise<void>;
}

/**
 * Reserve `durationSec` worth of ASR minutes for today. Returns the
 * reservation: `allowed: true` → proceed (call `release()` if the downstream
 * transcription fails and the minutes should be refunded); `allowed: false`
 * → over budget, the counter was already rolled back.
 *
 * `durationSec` ≤ 0 is treated as "don't know" and counted as 0 minutes —
 * the caller still gets to proceed (the per-call cost is bounded by the
 * provider's own media size limits).
 */
export async function reserveDailyAsrBudget(
  durationSec: number,
): Promise<AsrBudgetReservation> {
  const noop: AsrBudgetReservation = {
    allowed: true,
    release: async () => {},
  };
  const limit = dailyLimitMinutes();
  if (limit <= 0) return noop; // disabled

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
    return noop;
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
      return { allowed: false, release: async () => {} };
    }
    return {
      allowed: true,
      release: async () => {
        try {
          await redis.zrem(key, member);
        } catch {
          // refund is best-effort — a lost refund only over-counts the day
        }
      },
    };
  } catch (err) {
    console.warn(
      "[asr-budget] Redis error — failing open:",
      err instanceof Error ? err.message : String(err),
    );
    return noop;
  }
}

/**
 * Boolean wrapper preserving the original API for callers that never refund
 * (the Inspiration enrichment worker): reserve and discard the handle.
 */
export async function assertWithinDailyAsrBudget(
  durationSec: number,
): Promise<boolean> {
  const reservation = await reserveDailyAsrBudget(durationSec);
  return reservation.allowed;
}
