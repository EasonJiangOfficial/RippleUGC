/**
 * Viral-velocity gate — detects a SINGLE high-traction video of a brand-new
 * format so it can be promoted as a trending format even with zero copycats.
 *
 * Background: `discoverFormatCandidates()` normally requires a cluster of
 * ≥ minClusterSize videos from > 1 creator before it will propose a format.
 * That is the right default — it filters noise and one-off series. But it also
 * means a genuinely new format, proven by ONE video that is blowing up fast,
 * never surfaces until copycats appear (by which point it is no longer new).
 *
 * This module provides a deliberately CONSERVATIVE traction test. A
 * single-video format claim is a strong claim, so we would rather UNDER-fire
 * (miss a borderline case) than spam the catalogue with false formats. All
 * three gates below must pass.
 *
 * ── The three gates ──────────────────────────────────────────────────────────
 *   (a) RECENCY  — postedAt within VIRAL_RECENCY_DAYS, so the video is
 *                  genuinely NEW, not an old evergreen hit resurfacing.
 *   (b) FLOOR    — viewCount ≥ VIRAL_MIN_VIEWS, an absolute bar so the signal
 *                  is meaningful, not a small-account fluke.
 *   (c) VELOCITY — viewsPerHour ≥ VIRAL_MIN_VIEWS_PER_HOUR, where
 *                  viewsPerHour = viewCount / max(hoursSincePosted, MIN_HOURS).
 *                  This is what separates "blew up fast" from "slowly
 *                  accumulated views over months".
 *
 * ── Why these numbers ────────────────────────────────────────────────────────
 *   - VIRAL_MIN_VIEWS = 100_000: six figures is a defensible "this clearly
 *     resonated" bar across TikTok/IG/YouTube Shorts. Below that, a single
 *     video is too easy to hit organically or via a small paid boost to treat
 *     as a format-defining signal.
 *   - VIRAL_MIN_VIEWS_PER_HOUR = 5_000: 100k views in <24h ≈ 4.2k/h, so 5k/h
 *     means the video reached six figures in well under a day — unambiguously
 *     "fast". A video that took two weeks to reach 100k sits at ~300/h and is
 *     correctly rejected as a slow burn, not a viral format.
 *   - Combined, FLOOR + VELOCITY require ~100k views accumulated in ≲ 20h.
 *     That is the "blew up fast" profile we want and nothing weaker.
 *   - VIRAL_RECENCY_DAYS = 14: a format proven "now" should have posted in the
 *     last two weeks. Older hits are out of scope — they are either already
 *     captured as a multi-video cluster or no longer represent a *new* format.
 *   - MIN_HOURS_SINCE_POSTED = 1: floors the denominator so a video posted
 *     seconds ago does not divide by ~0 and report an absurd velocity. Treating
 *     the first hour as a full hour is conservative (it lowers viewsPerHour),
 *     which fits the under-fire bias.
 *
 * All four constants are module-level and overridable via env vars
 * (FORMAT_VIRAL_*) so they can be tuned in production without a redeploy of
 * application logic. Invalid/non-finite env values fall back to the default.
 */

/** Read a positive finite number from env, else fall back to `fallback`. */
function envNumber(key: string, fallback: number): number {
  const raw = process.env[key];
  if (raw === undefined) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * Absolute view floor — a single-video format must have cleared six figures.
 * Override with FORMAT_VIRAL_MIN_VIEWS.
 */
export const VIRAL_MIN_VIEWS = envNumber("FORMAT_VIRAL_MIN_VIEWS", 100_000);

/**
 * Velocity floor in views/hour — separates "blew up fast" from "slow burn".
 * Override with FORMAT_VIRAL_MIN_VIEWS_PER_HOUR.
 */
export const VIRAL_MIN_VIEWS_PER_HOUR = envNumber(
  "FORMAT_VIRAL_MIN_VIEWS_PER_HOUR",
  5_000,
);

/**
 * Recency window in days — the video must be genuinely new.
 * Override with FORMAT_VIRAL_RECENCY_DAYS.
 */
export const VIRAL_RECENCY_DAYS = envNumber("FORMAT_VIRAL_RECENCY_DAYS", 14);

/**
 * Denominator floor for the velocity calc, in hours. Prevents divide-by-near-
 * zero for freshly posted videos. Override with FORMAT_VIRAL_MIN_HOURS.
 */
export const MIN_HOURS_SINCE_POSTED = envNumber("FORMAT_VIRAL_MIN_HOURS", 1);

const MS_PER_HOUR = 60 * 60 * 1000;
const MS_PER_DAY = 24 * MS_PER_HOUR;

export interface ViralVelocityInput {
  /** Total view count of the video. */
  viewCount: number;
  /** When the video was posted on the platform (null/undefined if unknown). */
  postedAt: Date | null | undefined;
}

export interface ViralVelocityResult {
  viral: boolean;
  /** views / max(hoursSincePosted, MIN_HOURS_SINCE_POSTED); 0 when not computable. */
  viewsPerHour: number;
  /** Hours since posting, floored at MIN_HOURS_SINCE_POSTED. */
  hoursSincePosted: number;
  /** Human-readable reason the gate fired or did not. */
  reason: string;
}

/**
 * Detailed evaluation — returns the computed velocity + a reason. Pure: depends
 * only on inputs and the module constants (plus `now`, injectable for tests).
 *
 * Edge cases:
 *   - null/undefined/invalid postedAt → NOT viral (we cannot judge recency or
 *     velocity without a timestamp).
 *   - future-dated postedAt → NOT viral (negative age is nonsensical; treat as
 *     unknown rather than infinitely fast).
 *   - hoursSincePosted ≤ 0 (posted "now") → floored to MIN_HOURS_SINCE_POSTED.
 *   - non-finite/negative viewCount → treated as 0 (fails the floor).
 */
export function evaluateViralVelocity(
  input: ViralVelocityInput,
  now: Date = new Date(),
): ViralVelocityResult {
  const postedAt = input.postedAt;
  if (!(postedAt instanceof Date) || Number.isNaN(postedAt.getTime())) {
    return {
      viral: false,
      viewsPerHour: 0,
      hoursSincePosted: 0,
      reason: "missing or invalid postedAt",
    };
  }

  const ageMs = now.getTime() - postedAt.getTime();
  if (ageMs < 0) {
    return {
      viral: false,
      viewsPerHour: 0,
      hoursSincePosted: 0,
      reason: "postedAt is in the future",
    };
  }

  // (a) recency — genuinely new.
  const ageDays = ageMs / MS_PER_DAY;
  if (ageDays > VIRAL_RECENCY_DAYS) {
    return {
      viral: false,
      viewsPerHour: 0,
      hoursSincePosted: ageMs / MS_PER_HOUR,
      reason: `posted ${ageDays.toFixed(1)}d ago > ${VIRAL_RECENCY_DAYS}d recency window`,
    };
  }

  const viewCount =
    Number.isFinite(input.viewCount) && input.viewCount > 0
      ? input.viewCount
      : 0;

  // (c) velocity denominator — floor the hours so a brand-new video does not
  // report an absurd views/hour.
  const hoursSincePosted = Math.max(
    ageMs / MS_PER_HOUR,
    MIN_HOURS_SINCE_POSTED,
  );
  const viewsPerHour = viewCount / hoursSincePosted;

  // (b) absolute floor.
  if (viewCount < VIRAL_MIN_VIEWS) {
    return {
      viral: false,
      viewsPerHour,
      hoursSincePosted,
      reason: `viewCount ${viewCount} < ${VIRAL_MIN_VIEWS} floor`,
    };
  }

  // (c) velocity floor.
  if (viewsPerHour < VIRAL_MIN_VIEWS_PER_HOUR) {
    return {
      viral: false,
      viewsPerHour,
      hoursSincePosted,
      reason: `viewsPerHour ${viewsPerHour.toFixed(0)} < ${VIRAL_MIN_VIEWS_PER_HOUR} velocity floor`,
    };
  }

  return {
    viral: true,
    viewsPerHour,
    hoursSincePosted,
    reason: `viral: ${viewCount} views @ ${viewsPerHour.toFixed(0)}/h, posted ${ageDays.toFixed(1)}d ago`,
  };
}

/**
 * Boolean convenience wrapper around `evaluateViralVelocity`. Returns true only
 * when ALL three gates (recency, floor, velocity) pass.
 */
export function isViralVelocity(
  input: ViralVelocityInput,
  now: Date = new Date(),
): boolean {
  return evaluateViralVelocity(input, now).viral;
}
