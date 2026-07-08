/**
 * lib/va/schedule/on-brand-approval.ts
 *
 * `onBrandApproval` (§2.2 B) — the approval-time fill. When the VA marks a
 * video brand-approved, drop it into its campaign's next free grid slot that:
 *   (1) still leaves time for the warmup:  s − warmupPreMin ≥ now + 5 min
 *   (2) keeps the VA stagger:              |s − any placed time| ≥ vaMinGapMin
 *   (3) keeps the same-account gap:        |s − lastPostOnAccount| ≥ 120 min
 * If no slot qualifies today, roll forward day-by-day (re-materializing the
 * campaign's grid at the SAME local wall-time) and take the first slot that
 * clears the SAME predicate — the next-day fallback is no longer a blind pick.
 *
 * Jitter (deterministic per-video, ±3 min) is decided UP FRONT (FIX 3): the
 * HARD constraints — warmup-doable and the 120-min same-account gap — are
 * enforced against the FINAL time (base + jitter) so a negative jitter can never
 * shrink them below the floor. The SOFT VA stagger (15 min) is checked against
 * the pre-jitter base (matching the grid spacing + existing fill contract).
 *
 * PURE: no I/O, no input mutation. Returns a fresh UTC Date.
 */

import {
  addCalendarDays,
  instantToLocal,
  jitter,
  localMinToUtc,
  MAX_OVERFLOW_DAYS,
  MS_PER_MIN,
  PUBLISH_BUFFER_MIN,
  SAME_ACCOUNT_GAP,
  type CampaignDayGrid,
  type VaShiftProfile,
} from "./helpers";

/** Input to `onBrandApproval`. All Dates are absolute UTC instants. */
export interface OnBrandApprovalInput {
  /** The campaign whose grid the video fills. */
  readonly campaignId: string;
  /** The video's stable id — seeds the deterministic jitter. */
  readonly videoId: string;
  /** Grids from `buildDayGrids` for the current working day (any campaign order). */
  readonly grids: readonly CampaignDayGrid[];
  /** UTC instants already assigned across ALL of this VA's work (stagger pool). */
  readonly placedTimesUtc: readonly Date[];
  /** Most recent post to this campaign's account, or null if none. */
  readonly lastPostOnAccountUtc: Date | null;
  /** "Now" — the moment the approval landed. */
  readonly nowUtc: Date;
  /** The VA's shift profile (timezone + gap + warmup lead). */
  readonly profile: VaShiftProfile;
}

/**
 * Thrown when no grid slot qualifies within the `MAX_OVERFLOW_DAYS` horizon —
 * every candidate is un-warmable, collides with another placed post, or breaks
 * the same-account gap. Distinct + exported so the dispatch layer (a later
 * increment) can catch it and raise an admin "no posting slot available"
 * alert instead of silently scheduling onto an occupied slot (Codex HIGH #2).
 */
export class NoQualifyingSlotError extends Error {
  constructor(
    readonly campaignId: string,
    readonly videoId: string,
    readonly horizonDays: number,
  ) {
    super(
      `onBrandApproval: no qualifying slot for campaign ${campaignId} (video ${videoId}) within ${horizonDays} days — capacity/backlog issue`,
    );
    this.name = "NoQualifyingSlotError";
  }
}

/**
 * Pick the UTC instant a brand-approved video should be scheduled at.
 * @throws {Error} if the campaign has no grid, or its grid has no slots.
 * @throws {NoQualifyingSlotError} if no slot qualifies within the horizon.
 */
export function onBrandApproval(input: OnBrandApprovalInput): Date {
  const {
    campaignId,
    videoId,
    grids,
    placedTimesUtc,
    lastPostOnAccountUtc,
    nowUtc,
    profile,
  } = input;

  const grid = grids.find((g) => g.campaignId === campaignId);
  if (!grid) {
    throw new Error(`onBrandApproval: no grid for campaign ${campaignId}`);
  }
  if (grid.slots.length === 0) {
    throw new Error(
      `onBrandApproval: campaign ${campaignId} has an empty grid (dailyVideos 0?)`,
    );
  }

  const slots = [...grid.slots].sort((a, b) => a.getTime() - b.getTime());

  const gapMs = profile.vaMinGapMin * MS_PER_MIN;
  const warmupPreMs = profile.warmupPreMin * MS_PER_MIN;
  const earliestFillMs = nowUtc.getTime() + PUBLISH_BUFFER_MIN * MS_PER_MIN;
  const sameAccountMs = SAME_ACCOUNT_GAP * MS_PER_MIN;
  const lastMs = lastPostOnAccountUtc?.getTime() ?? null;
  // FIX 3: jitter chosen before selection so the HARD gaps below see the FINAL
  // instant, not the pre-jitter base.
  const jitterMs = jitter(videoId) * MS_PER_MIN;

  /**
   * The unified qualification predicate (FIX 2/FIX 3). `baseMs` is a candidate
   * grid-slot instant; the returned slot will be `baseMs + jitterMs`.
   * - warmup-doable (HARD): checked against the FINAL time.
   * - VA stagger (SOFT): checked against the pre-jitter BASE.
   * - same-account 120-min (HARD): checked against the FINAL time.
   */
  const qualifies = (baseMs: number): boolean => {
    const finalMs = baseMs + jitterMs;
    // (1) warmup must still be doable before the FINAL slot.
    if (finalMs - warmupPreMs < earliestFillMs) return false;
    // (2) VA stagger vs every already-placed time (BASE, unchanged contract).
    for (const p of placedTimesUtc) {
      if (Math.abs(baseMs - p.getTime()) < gapMs) return false;
    }
    // (3) same-account anti-spam gap (FINAL — a −jitter must not shrink it).
    if (lastMs !== null && Math.abs(finalMs - lastMs) < sameAccountMs) {
      return false;
    }
    return true;
  };

  // FIX 2: unify same-day fill and next-day fallback under ONE predicate. For
  // dayOffset 0,1,2,… re-materialize every grid slot at the SAME local wall-time
  // on that day (DST-correct) and return the FIRST that qualifies. dayOffset 0
  // reproduces today's slots exactly; each later day re-anchors identically.
  for (let dayOffset = 0; dayOffset <= MAX_OVERFLOW_DAYS; dayOffset += 1) {
    for (const slot of slots) {
      const baseMs = materializeOnDay(slot, dayOffset, profile.timezone);
      if (baseMs === null) continue; // nonexistent local time that day → skip
      if (qualifies(baseMs)) return new Date(baseMs + jitterMs);
    }
  }

  // Horizon exhausted: every slot on every day within the window is un-warmable
  // or collides. Fail loudly (Codex HIGH #2) rather than return an occupied slot
  // — the caller surfaces this as an admin "no slot available" alert.
  throw new NoQualifyingSlotError(campaignId, videoId, MAX_OVERFLOW_DAYS);
}

/**
 * Re-materialize a UTC slot at its SAME local wall-time `dayOffset` calendar
 * days later (DST-correct). Returns the new UTC ms, or `null` if that wall-time
 * does not exist on the target day (spring-forward gap) so the caller can skip
 * it. `dayOffset = 0` round-trips the original slot back to itself.
 */
function materializeOnDay(
  slot: Date,
  dayOffset: number,
  timeZone: string,
): number | null {
  const { cal, min } = instantToLocal(slot, timeZone);
  const targetCal = addCalendarDays(cal, dayOffset);
  try {
    return localMinToUtc(targetCal, min, timeZone).getTime();
  } catch {
    return null; // nonexistent local time (DST gap) — no slot at this wall-time.
  }
}
