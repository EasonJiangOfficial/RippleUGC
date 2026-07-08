/**
 * lib/va/schedule/types.ts
 *
 * Shared types + constants for the PURE VA posting scheduler (§2 of
 * ultra-workflow-v2.md). Zero I/O, zero dependencies — plain data only.
 */

// ─── Shared types ───────────────────────────────────────────────────────────

/** A break window inside a VA's shift, in minutes-from-local-midnight. */
export interface ShiftBreak {
  /** Inclusive start, minutes from local midnight. */
  readonly startMin: number;
  /** Exclusive end, minutes from local midnight. */
  readonly endMin: number;
}

/**
 * One human VA's shift definition. All `*Min` fields are minutes-from-midnight
 * in the VA's LOCAL IANA timezone.
 */
export interface VaShiftProfile {
  /** IANA zone, e.g. "America/Los_Angeles". */
  readonly timezone: string;
  /** Shift start, minutes from local midnight (e.g. 12:00 → 720). */
  readonly shiftStartMin: number;
  /** Shift end, minutes from local midnight (e.g. 20:00 → 1200). */
  readonly shiftEndMin: number;
  /** Breaks (lunch, etc.) within the shift. */
  readonly breaks: readonly ShiftBreak[];
  /** Minimum stagger between any two of this VA's warmups, minutes. */
  readonly vaMinGapMin: number;
  /** Pre-post warmup lead, minutes (block starts at T − warmupPreMin). */
  readonly warmupPreMin: number;
  /** Post-post engage tail, minutes (block ends at T + warmupPostMin). */
  readonly warmupPostMin: number;
}

/** One brand campaign's per-day posting requirement. */
export interface CampaignSlot {
  readonly campaignId: string;
  readonly creatorId: string;
  /** Videos to post for this campaign today. */
  readonly dailyVideos: number;
  /** Consecutive-post interval for this campaign, minutes. */
  readonly intervalMin: number;
  /** Stable key for the connected account (same-account-gap enforcement). */
  readonly accountKey: string;
}

/** The slot template produced for one campaign on one day. */
export interface CampaignDayGrid {
  readonly campaignId: string;
  /** UTC instants, ascending. */
  readonly slots: Date[];
}

/**
 * Result of the pre-flight capacity guard.
 *
 * `ok` folds BOTH feasibility checks: `ok = timeFeasible && phaseFeasible`.
 * `timeFeasible` (usable-minute budget) and `phaseFeasible` (collision-free
 * offset phasing) are reported separately so callers can diagnose WHICH
 * constraint a roster violates. `usableMinutes`/`requiredMinutes` retain their
 * original meaning for back-compat.
 */
export interface CapacityReport {
  readonly ok: boolean;
  readonly usableMinutes: number;
  readonly requiredMinutes: number;
  /**
   * True when distinct per-campaign phase offsets stay collision-free — i.e.
   * `activeCampaigns × vaMinGapMin ≤ intervalMin` in the equal-interval case,
   * or (mixed intervals) no two raw first-cycle slots fall within vaMinGapMin.
   */
  readonly phaseFeasible: boolean;
  /** True when `requiredMinutes ≤ usableMinutes` (shift-length budget). */
  readonly timeFeasible: boolean;
}

/** A wall-clock calendar date (1-based month). */
export interface CalendarDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

/** The normalized, validated usable shift window for a given day. */
export interface UsableWindow {
  readonly cal: CalendarDate;
  readonly startMin: number;
  readonly endMin: number;
  /** Breaks clamped to the shift, sorted ascending, overlaps merged. */
  readonly breaks: readonly ShiftBreak[];
}

// ─── Constants (§2.2) ────────────────────────────────────────────────────────

/** Warmup-load stagger across ALL of a VA's work, minutes. */
export const VA_MIN_GAP = 15;
/** Platform anti-spam floor between posts to the same account, minutes. */
export const SAME_ACCOUNT_GAP = 120;
/** Warmup pre-lead, minutes (block [T−WARMUP_PRE, T+WARMUP_POST]). */
export const WARMUP_PRE = 10;
/** Warmup post-tail, minutes. */
export const WARMUP_POST = 5;
/** Default per-campaign consecutive-post interval, minutes. */
export const DEFAULT_INTERVAL = 120;
/** Minimum lead (minutes) a slot must clear beyond `now` to be fillable. */
export const PUBLISH_BUFFER_MIN = 5;
/** Anti-fingerprint jitter bound, minutes (±). */
export const JITTER_MAX_MIN = 3;
/** Safety cap on day rollovers when placing overflow slots. */
export const MAX_OVERFLOW_DAYS = 14;

export const MS_PER_MIN = 60_000;
export const MINUTES_PER_DAY = 1440;
