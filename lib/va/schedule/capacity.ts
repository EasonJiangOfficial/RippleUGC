/**
 * lib/va/schedule/capacity.ts
 *
 * PURE pre-flight capacity + phase-feasibility guard (§2.2) plus the usable
 * shift window and break-merge helper. Zero I/O, no input mutation.
 */

import { parseDateISO } from "./tz";
import {
  MINUTES_PER_DAY,
  type CampaignSlot,
  type CapacityReport,
  type ShiftBreak,
  type UsableWindow,
  type VaShiftProfile,
} from "./types";

/**
 * Canonical campaign ordering for phase-offset assignment:
 * `(creatorId, campaignId)` ascending. Shared by `buildDayGrids` (which assigns
 * `offset_i = i × vaMinGapMin` over active campaigns in this order) and the
 * phase-feasibility check below, so the guard predicts the grid's ACTUAL phases.
 */
export function compareCampaignOrder(a: CampaignSlot, b: CampaignSlot): number {
  if (a.creatorId !== b.creatorId) return a.creatorId < b.creatorId ? -1 : 1;
  if (a.campaignId !== b.campaignId) return a.campaignId < b.campaignId ? -1 : 1;
  return 0;
}

/**
 * Clamp breaks to `[shiftStart, shiftEnd]`, drop empties, sort by start, then
 * MERGE overlapping/adjacent intervals into their union (FIX 4). Returning the
 * union — not the raw list — is what lets `capacityGuard` subtract each covered
 * minute exactly once instead of double-counting overlapping breaks. Inputs are
 * never mutated; every returned interval is a fresh object.
 */
export function mergeBreaks(
  breaks: readonly ShiftBreak[],
  shiftStart: number,
  shiftEnd: number,
): ShiftBreak[] {
  const clamped = breaks
    .filter((b) => b.endMin > b.startMin)
    .map((b) => ({
      startMin: Math.max(b.startMin, shiftStart),
      endMin: Math.min(b.endMin, shiftEnd),
    }))
    .filter((b) => b.endMin > b.startMin)
    .sort((a, b) => a.startMin - b.startMin);

  const merged: ShiftBreak[] = [];
  for (const b of clamped) {
    const last = merged[merged.length - 1];
    // `<=` treats touching intervals (b.start == last.end) as adjacent → merge.
    if (last && b.startMin <= last.endMin) {
      if (b.endMin > last.endMin) {
        merged[merged.length - 1] = { startMin: last.startMin, endMin: b.endMin };
      }
    } else {
      merged.push({ startMin: b.startMin, endMin: b.endMin });
    }
  }
  return merged;
}

/**
 * Validate a profile + date and produce the usable window. `breaks` are clamped
 * to the shift, sorted, and overlap-merged (so slot placement / capacity math
 * see a clean disjoint set).
 */
export function usableWindow(
  profile: VaShiftProfile,
  dateISO: string,
): UsableWindow {
  const cal = parseDateISO(dateISO);
  const { shiftStartMin, shiftEndMin } = profile;
  if (
    !Number.isInteger(shiftStartMin) ||
    !Number.isInteger(shiftEndMin) ||
    shiftStartMin < 0 ||
    shiftEndMin > MINUTES_PER_DAY ||
    shiftStartMin >= shiftEndMin
  ) {
    throw new Error(
      `Invalid shift window: start=${shiftStartMin} end=${shiftEndMin}`,
    );
  }
  if (profile.vaMinGapMin <= 0) {
    throw new Error(`vaMinGapMin must be > 0 (got ${profile.vaMinGapMin})`);
  }
  const breaks = mergeBreaks(profile.breaks, shiftStartMin, shiftEndMin);
  return { cal, startMin: shiftStartMin, endMin: shiftEndMin, breaks };
}

/**
 * Phase feasibility (FIX 1): would the distinct per-campaign offsets that
 * `buildDayGrids` assigns actually stay collision-free, or do they wrap and
 * collide? The equal-interval invariant "distinct offsets ⇒ collision-free"
 * only holds while `activeCampaigns × vaMinGapMin ≤ intervalMin`; beyond that,
 * `offset_i = i×gap ≥ interval` re-enters an earlier campaign's phase and the
 * two collide every cycle (skipBreaks then silently destroys the cadence).
 *
 *  - Equal-interval case (all active share one intervalMin): closed form
 *    `count × gap ≤ interval`.
 *  - Mixed-interval case: simulate the first-cycle raw phase minutes
 *    (`offset_i + k×interval` within the shift) across all active campaigns and
 *    reject if any two raw slots fall within `gap`.
 */
function phaseFeasible(
  profile: VaShiftProfile,
  campaigns: readonly CampaignSlot[],
): boolean {
  const gap = profile.vaMinGapMin;
  const active = campaigns.filter((c) => c.dailyVideos > 0);
  if (active.length <= 1) return true;
  if (gap <= 0) return false; // a non-positive stagger can never be honored

  const intervals = new Set(active.map((c) => c.intervalMin));
  if (intervals.size === 1) {
    const interval = active[0].intervalMin;
    return active.length * gap <= interval;
  }

  // Mixed intervals — enumerate raw first-cycle phase minutes. `offset_i` uses
  // the SAME (creatorId, campaignId) order + i×gap that `buildDayGrids` uses.
  const shiftLen = Math.max(0, profile.shiftEndMin - profile.shiftStartMin);
  const ordered = [...active].sort(compareCampaignOrder);
  const raw: number[] = [];
  ordered.forEach((c, i) => {
    const offset = i * gap;
    for (let k = 0; k < c.dailyVideos; k += 1) {
      const m = offset + k * c.intervalMin;
      if (m > shiftLen) break; // overflows to next day → re-anchors (subset)
      raw.push(m);
      if (c.intervalMin <= 0) break; // guard a non-advancing loop
    }
  });
  raw.sort((a, b) => a - b);
  for (let i = 1; i < raw.length; i += 1) {
    if (raw[i] - raw[i - 1] < gap) return false;
  }
  return true;
}

/**
 * Pre-flight capacity check. Combines TWO independent constraints:
 *
 *  - `timeFeasible`: shift (minus merged breaks) has enough usable minutes for
 *    every campaign's warmup load at the min-gap floor.
 *      usableMinutes  = shift length − Σ merged-break durations.
 *      requiredMinutes = Σ max(0, dailyVideos) × vaMinGapMin.
 *  - `phaseFeasible`: the assigned offsets stay collision-free (see above).
 *
 * `ok = timeFeasible && phaseFeasible` (back-compat: `ok` still gates, but now
 * also fails a phase-infeasible roster that would silently collide).
 */
export function capacityGuard(
  profile: VaShiftProfile,
  campaigns: readonly CampaignSlot[],
): CapacityReport {
  const shiftStart = profile.shiftStartMin;
  const shiftEnd = profile.shiftEndMin;
  const shiftLen = Math.max(0, shiftEnd - shiftStart);
  const merged = mergeBreaks(profile.breaks, shiftStart, shiftEnd);
  const breakMinutes = merged.reduce(
    (sum, b) => sum + (b.endMin - b.startMin),
    0,
  );
  const usableMinutes = Math.max(0, shiftLen - breakMinutes);
  const requiredMinutes = campaigns.reduce(
    (sum, c) => sum + Math.max(0, c.dailyVideos) * profile.vaMinGapMin,
    0,
  );
  const timeFeasible = requiredMinutes <= usableMinutes;
  const phaseOk = phaseFeasible(profile, campaigns);
  return {
    ok: timeFeasible && phaseOk,
    usableMinutes,
    requiredMinutes,
    phaseFeasible: phaseOk,
    timeFeasible,
  };
}
