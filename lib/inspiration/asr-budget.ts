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
 * The placeholder duration a caller RESERVES before an ASR call whose real
 * length isn't known yet (60s ≈ one short-form clip). The caller reconciles
 * the reservation to Groq's actual reported duration once the transcript
 * returns. Booking a nominal-then-reconcile figure is what makes the daily cap
 * actually accrue minutes — the previous callers booked 0 (unknown duration),
 * so the cap could never trip.
 */
export const NOMINAL_ASR_SEC = 60;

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

/**
 * Exported read-only accessor for the resolved daily cap — lets callers that
 * need to REPORT the ceiling (e.g. lib/transcribe-budget.ts's exhaustion
 * alert) reuse the exact same env-parsing precedence as the enforcement path
 * above, instead of re-deriving it and risking the two silently disagreeing.
 * Never used to gate the reserve/allow decision itself — that stays in
 * {@link reserveDailyAsrBudget}.
 */
export function resolvedDailyLimitMinutes(): number {
  return dailyLimitMinutes();
}

/** UTC YYYY-MM-DD bucket — matches the capacity watcher's per-day window. */
function todayBucket(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** The Redis key the day's counter lives under. */
export function asrBudgetKey(now: Date = new Date()): string {
  return `inspiration:asr:minutes:${todayBucket(now)}`;
}

/**
 * The instant the daily ASR budget bucket rolls over — the START of the next
 * UTC day. A row deferred because today's budget was exhausted (F4) becomes
 * re-eligible for transcription exactly when a fresh day's counter starts, so
 * the enrich pipeline stamps `asrDeferredUntil` to this and the worker selectors
 * re-pick the row only once `asrDeferredUntil <= now()`. Aligns with
 * {@link todayBucket}/{@link asrBudgetKey}'s UTC-day boundary (both slice
 * `toISOString()`), so the deferral window and the counter roll over together.
 */
export function nextAsrBudgetResetAt(now: Date = new Date()): Date {
  return new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + 1,
      0,
      0,
      0,
      0,
    ),
  );
}

/** A budget reservation: `allowed` + `release()` / `reconcile()`. */
export interface AsrBudgetReservation {
  allowed: boolean;
  /**
   * Refund this reservation (zrem its audit entry) — for callers whose
   * downstream transcription FAILED after reserving, so the failed attempt
   * doesn't eat the day's budget. Releasing a disabled/failed-open or
   * already-rolled-back reservation is a safe no-op.
   */
  release: () => Promise<void>;
  /**
   * Update this reservation's booked minutes to the ACTUAL transcribed length
   * once known (e.g. Groq's reported audio duration). Rewrites the ZSET
   * member's score in place — `zadd` on an existing member is an update, not a
   * duplicate — and preserves the key's audit TTL. The cap is deliberately
   * SOFT: reconcile does NOT re-enforce the limit or roll back, so a day can
   * overshoot by the real length of the trailing row that tipped it over.
   * Best-effort: a Redis error is swallowed (worst case the day keeps the
   * nominal estimate). No-op for a disabled / failed-open / rolled-back
   * reservation.
   */
  reconcile: (actualSec: number) => Promise<void>;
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
    reconcile: async () => {},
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
      return {
        allowed: false,
        release: async () => {},
        reconcile: async () => {},
      };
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
      reconcile: async (actualSec: number) => {
        try {
          // Rewrite THIS member's score to the real transcribed minutes.
          // `zadd` on an existing member updates the score in place. Refresh
          // the audit TTL so the reconciled figure outlives the same window
          // the nominal reservation would have. SOFT cap: no re-check here.
          const actualMinutes = actualSec > 0 ? actualSec / 60 : 0;
          await redis.zadd(key, actualMinutes, member);
          await redis.expire(key, 48 * 60 * 60);
        } catch {
          // best-effort — a lost reconcile only leaves the nominal estimate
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
 * Best-effort PEEK at today's total reserved minutes, WITHOUT reserving
 * anything. Returns `null` on any Redis error (fail open — this is
 * observability only, for an exhaustion alert's context; it must never block
 * or gate the actual reserve/allow decision, which stays in
 * {@link reserveDailyAsrBudget}).
 */
export async function currentAsrMinutesSpent(
  now: Date = new Date(),
): Promise<number | null> {
  try {
    const redis = getPublisher();
    const totals = await redis.zrange(asrBudgetKey(now), 0, -1, "WITHSCORES");
    let totalMinutes = 0;
    for (let i = 1; i < totals.length; i += 2) {
      const n = Number(totals[i]);
      if (Number.isFinite(n)) totalMinutes += n;
    }
    return totalMinutes;
  } catch {
    return null;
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

/**
 * A "meter" wrapping the reserve → reconcile / release lifecycle for one ASR
 * call whose real duration isn't known up front (the worker path):
 *
 *   1. Reserve {@link NOMINAL_ASR_SEC} up front — booked BEFORE the Groq call
 *      so an over-budget day blocks transcription before it starts.
 *   2. `onAsrDuration(sec)` — the transcription step reports Groq's real
 *      duration through this once it has a usable transcript (wire it into
 *      `recoverAwareTranscribe`'s `onAsrDuration` dep, or call it directly).
 *   3. `settle()` — reconcile the reservation to that real duration, or REFUND
 *      it when no audio was processed (cached hit / skipped / failed, i.e.
 *      `onAsrDuration` never fired). Idempotent; safe to call in a `finally`.
 *
 * `allowed` is false when the day is already over budget — the caller should
 * skip transcription (and `settle()` is then a no-op, nothing was booked).
 */
export interface AsrMeter {
  allowed: boolean;
  onAsrDuration: (sec: number | null) => void;
  settle: () => Promise<void>;
}

export async function openAsrMeter(): Promise<AsrMeter> {
  const reservation = await reserveDailyAsrBudget(NOMINAL_ASR_SEC);
  // `undefined` = onAsrDuration never fired → no audio processed → refund.
  // `number | null` = fired (null means Groq reported no usable duration).
  let capturedSec: number | null | undefined;
  let settled = false;

  return {
    allowed: reservation.allowed,
    onAsrDuration: (sec) => {
      capturedSec = sec;
    },
    settle: async () => {
      if (settled) return;
      settled = true;
      if (!reservation.allowed) return; // nothing booked (or rolled back)
      if (capturedSec === undefined) {
        // ASR never produced a transcript — refund the nominal hold.
        await reservation.release();
        return;
      }
      // Reconcile to Groq's real reported length; a missing (null) or
      // non-positive value keeps the nominal reservation (honest "we
      // transcribed something of unknown length").
      const actualSec =
        typeof capturedSec === "number" && capturedSec > 0
          ? capturedSec
          : NOMINAL_ASR_SEC;
      await reservation.reconcile(actualSec);
    },
  };
}
