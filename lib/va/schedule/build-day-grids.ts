/**
 * lib/va/schedule/build-day-grids.ts
 *
 * `buildDayGrids` (§2.2 A) — deterministic per-campaign slot templates anchored
 * to the VA's own shift. PURE: no I/O, no input mutation.
 *
 * For active campaign i (active = dailyVideos > 0, sorted by (creatorId,
 * campaignId)):
 *   offset_i = i × vaMinGapMin              (distinct phase per ACTIVE campaign)
 *   slot_k   = shiftStart + offset_i + k × intervalMin,  k ∈ [0, dailyVideos)
 * then `skipBreaks` (break-avoid + global stagger), then overflow: any slot past
 * the shift end rolls to the next working day's grid start.
 *
 * The stagger constraint is GLOBAL across the VA's campaigns, so placed minutes
 * are pooled per day and every campaign's slots are resolved against that pool
 * — equal per-brand intervals + distinct per-brand offsets keep the grid
 * collision-free, with `skipBreaks` as the safety net when offsets wrap.
 *
 * FEASIBILITY ASSUMPTION (FIX 1): this builder is best-effort and assumes a
 * PHASE-FEASIBLE roster — i.e. one for which `capacityGuard(...).phaseFeasible`
 * is true. When it is not (e.g. activeCampaigns × vaMinGapMin > intervalMin, so
 * offsets wrap past the interval and two campaigns share a phase), `skipBreaks`
 * will still place every slot, but it silently absorbs the collision by pushing
 * — quietly degrading the intended per-brand cadence. `capacityGuard` is the
 * enforcement point (a later increment gates on it); the builder does NOT
 * re-validate here.
 *
 * FIX 6: a paused campaign (dailyVideos = 0) consumes NO offset — offsets are
 * indexed over active campaigns only, so pausing a brand never shifts the
 * surviving brands' phases. A 0-video campaign still returns an empty grid.
 */

import {
  addCalendarDays,
  compareCampaignOrder,
  localMinToUtc,
  skipBreaks,
  usableWindow,
  MAX_OVERFLOW_DAYS,
  type CalendarDate,
  type CampaignDayGrid,
  type CampaignSlot,
  type VaShiftProfile,
} from "./helpers";

/**
 * Build the day's slot grid for every campaign assigned to one VA.
 *
 * @param profile    the VA's shift (timezone + window + breaks + gap).
 * @param campaigns  the VA's active brand campaigns (any order; sorted inside).
 * @param dateISO    the working day, "YYYY-MM-DD", interpreted in the VA's tz.
 * @returns          one grid per campaign, in the SAME order as the input
 *                   `campaigns` array (each grid's slots ascending, UTC).
 */
export function buildDayGrids(
  profile: VaShiftProfile,
  campaigns: readonly CampaignSlot[],
  dateISO: string,
): CampaignDayGrid[] {
  const window = usableWindow(profile, dateISO);
  const gap = profile.vaMinGapMin;
  const baseCal = window.cal;

  // Placed local minutes pooled PER day-index (0 = dateISO, 1 = next day, …),
  // shared across all campaigns so the stagger is global.
  const placedByDay = new Map<number, number[]>();
  const placedFor = (dayIndex: number): number[] => {
    const existing = placedByDay.get(dayIndex);
    if (existing) return existing;
    const created: number[] = [];
    placedByDay.set(dayIndex, created);
    return created;
  };

  const sorted = [...campaigns].sort(compareCampaignOrder);

  // FIX 6: phase offsets are indexed over ACTIVE campaigns (dailyVideos > 0)
  // only, so a paused 0-video campaign never shifts an active campaign's phase.
  const offsetIndexByCampaign = new Map<string, number>();
  sorted
    .filter((c) => c.dailyVideos > 0)
    .forEach((c, i) => offsetIndexByCampaign.set(c.campaignId, i));

  // Compute grids keyed by campaignId (in sorted/processing order), then emit in
  // the caller's original order.
  const gridByCampaign = new Map<string, Date[]>();

  sorted.forEach((campaign) => {
    validateCampaign(campaign);

    // Paused campaign → empty grid, consumes no offset (FIX 6).
    if (campaign.dailyVideos === 0) {
      gridByCampaign.set(campaign.campaignId, []);
      return;
    }

    const offset = (offsetIndexByCampaign.get(campaign.campaignId) ?? 0) * gap;
    const slots: Date[] = [];
    let dayIndex = 0;
    // Per-day slot index: each slot is anchored INDEPENDENTLY at the base
    // cadence `windowStart + offset + dayLocalK * interval` (contract §2.2A),
    // so a break-push on one slot never drifts the later slots. `dayLocalK`
    // resets to 0 whenever the campaign overflows onto a new working day
    // (overflow re-anchors at the next day's grid start).
    let dayLocalK = 0;

    for (let k = 0; k < campaign.dailyVideos; k += 1) {
      let placedMin = 0;
      // Roll forward across working days until the slot fits before shift end.
      for (let attempt = 0; ; attempt += 1) {
        if (attempt > MAX_OVERFLOW_DAYS) {
          throw new Error(
            `buildDayGrids: campaign ${campaign.campaignId} could not place ` +
              `slot ${k} within ${MAX_OVERFLOW_DAYS} days — check shift/interval`,
          );
        }
        const baseMin = window.startMin + offset + dayLocalK * campaign.intervalMin;
        placedMin = skipBreaks(
          baseMin,
          window.breaks,
          placedFor(dayIndex),
          gap,
        );
        if (placedMin <= window.endMin) break;
        // Overflow: roll to the next working day, re-anchor at grid start.
        dayIndex += 1;
        dayLocalK = 0;
      }
      placedFor(dayIndex).push(placedMin);
      const cal: CalendarDate = addCalendarDays(baseCal, dayIndex);
      slots.push(localMinToUtc(cal, placedMin, profile.timezone));
      // Next slot of THIS campaign anchors at the next base-cadence step on the
      // current day (NOT chained off the possibly-pushed `placedMin`).
      dayLocalK += 1;
    }

    gridByCampaign.set(campaign.campaignId, slots);
  });

  return campaigns.map((c) => ({
    campaignId: c.campaignId,
    slots: gridByCampaign.get(c.campaignId) ?? [],
  }));
}

function validateCampaign(c: CampaignSlot): void {
  if (!Number.isInteger(c.dailyVideos) || c.dailyVideos < 0) {
    throw new Error(
      `Invalid dailyVideos for campaign ${c.campaignId}: ${c.dailyVideos}`,
    );
  }
  if (!Number.isInteger(c.intervalMin) || c.intervalMin <= 0) {
    throw new Error(
      `Invalid intervalMin for campaign ${c.campaignId}: ${c.intervalMin}`,
    );
  }
}
