/**
 * lib/va/schedule/on-brand-approval.ts
 *
 * `onBrandApproval` (§2.2 B) — the approval-time fill. When the VA marks a
 * video brand-approved, drop it into its campaign's next free grid slot that:
 *   (1) still leaves time for the warmup:  s − warmupPreMin ≥ now + 5 min
 *   (2) keeps the VA stagger:              |s − any placed time| ≥ vaMinGapMin
 *   (3) keeps the same-account gap:        |s − lastPostOnAccount| ≥ 120 min
 * If no slot qualifies today, use the campaign's first slot on the next working
 * day. Deterministic per-video jitter (±3 min) is applied LAST.
 *
 * PURE: no I/O, no input mutation. Returns a fresh UTC Date.
 */

import {
  addCalendarDays,
  instantToLocal,
  jitter,
  localMinToUtc,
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
 * Pick the UTC instant a brand-approved video should be scheduled at.
 * @throws if the campaign has no grid, or its grid has no slots.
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

  const chosen = slots.find((s) => {
    const t = s.getTime();
    // (1) warmup must still be doable before the slot.
    if (t - warmupPreMs < earliestFillMs) return false;
    // (2) VA stagger vs every already-placed time.
    for (const p of placedTimesUtc) {
      if (Math.abs(t - p.getTime()) < gapMs) return false;
    }
    // (3) same-account anti-spam gap.
    if (lastMs !== null && Math.abs(t - lastMs) < sameAccountMs) return false;
    return true;
  });

  const base = chosen ?? nextWorkingDayFirstSlot(slots[0], profile);
  const jitterMs = jitter(videoId) * MS_PER_MIN;
  return new Date(base.getTime() + jitterMs);
}

/**
 * The campaign's first slot on the next working day: the earliest current slot
 * re-materialized at the same local wall-clock time one calendar day later
 * (DST-correct). Pilot shifts run 7 days/week, so "next working day" is simply
 * the next calendar day.
 */
function nextWorkingDayFirstSlot(
  firstSlot: Date,
  profile: VaShiftProfile,
): Date {
  const { cal, min } = instantToLocal(firstSlot, profile.timezone);
  const nextCal = addCalendarDays(cal, 1);
  return localMinToUtc(nextCal, min, profile.timezone);
}
