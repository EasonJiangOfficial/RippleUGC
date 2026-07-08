/**
 * lib/va/schedule/build-day-grids.ts
 *
 * `buildDayGrids` (§2.2 A) — deterministic per-campaign slot templates anchored
 * to the VA's own shift. PURE: no I/O, no input mutation.
 *
 * For campaign i (campaigns sorted by (creatorId, campaignId)):
 *   offset_i = i × vaMinGapMin              (distinct phase per campaign)
 *   slot_k   = shiftStart + offset_i + k × intervalMin,  k ∈ [0, dailyVideos)
 * then `skipBreaks` (break-avoid + global stagger), then overflow: any slot past
 * the shift end rolls to the next working day's grid start.
 *
 * The stagger constraint is GLOBAL across the VA's campaigns, so placed minutes
 * are pooled per day and every campaign's slots are resolved against that pool
 * — equal per-brand intervals + distinct per-brand offsets keep the grid
 * collision-free, with `skipBreaks` as the safety net when offsets wrap.
 */

import {
  addCalendarDays,
  localMinToUtc,
  skipBreaks,
  usableWindow,
  MAX_OVERFLOW_DAYS,
  type CalendarDate,
  type CampaignDayGrid,
  type CampaignSlot,
  type VaShiftProfile,
} from "./helpers";

/** Deterministic sort key: (creatorId, campaignId) ascending. */
function sortCampaigns(
  campaigns: readonly CampaignSlot[],
): CampaignSlot[] {
  return [...campaigns].sort((a, b) => {
    if (a.creatorId !== b.creatorId) {
      return a.creatorId < b.creatorId ? -1 : 1;
    }
    if (a.campaignId !== b.campaignId) {
      return a.campaignId < b.campaignId ? -1 : 1;
    }
    return 0;
  });
}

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

  const sorted = sortCampaigns(campaigns);

  // Compute grids keyed by campaignId (in sorted/processing order), then emit in
  // the caller's original order.
  const gridByCampaign = new Map<string, Date[]>();

  sorted.forEach((campaign, i) => {
    validateCampaign(campaign);
    const offset = i * gap;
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
