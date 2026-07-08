/**
 * Smoke test — proves buildDayGrids + onBrandApproval + capacityGuard run and
 * produce coherent, DST-correct output. Exhaustive edge-case coverage is the
 * Phase B test-author's job; this file just exercises the public API.
 */

import { describe, it, expect } from "vitest";
import {
  buildDayGrids,
  onBrandApproval,
  capacityGuard,
  instantToLocal,
  VA_MIN_GAP,
  type VaShiftProfile,
  type CampaignSlot,
} from "@/lib/va/schedule";

// VA shift: 12:00–20:00 America/Los_Angeles, lunch 15:00–15:30.
const PROFILE: VaShiftProfile = {
  timezone: "America/Los_Angeles",
  shiftStartMin: 12 * 60, // 720
  shiftEndMin: 20 * 60, // 1200
  breaks: [{ startMin: 15 * 60, endMin: 15 * 60 + 30 }],
  vaMinGapMin: VA_MIN_GAP,
  warmupPreMin: 10,
  warmupPostMin: 5,
};

// Sorted by (creatorId, campaignId): "jake"/"gymshark" < "jake"/"nutrico".
const CAMPAIGNS: readonly CampaignSlot[] = [
  {
    campaignId: "nutrico",
    creatorId: "jake",
    dailyVideos: 3,
    intervalMin: 120,
    accountKey: "jake-nutrico",
  },
  {
    campaignId: "gymshark",
    creatorId: "jake",
    dailyVideos: 2,
    intervalMin: 120,
    accountKey: "jake-gymshark",
  },
];

const DATE = "2026-07-08"; // summer → PDT (UTC−7)

describe("lib/va/schedule smoke", () => {
  it("buildDayGrids anchors to the shift with distinct phase offsets", () => {
    const grids = buildDayGrids(PROFILE, CAMPAIGNS, DATE);
    expect(grids.map((g) => g.campaignId)).toEqual(["nutrico", "gymshark"]);

    const nutrico = grids.find((g) => g.campaignId === "nutrico")!;
    const gymshark = grids.find((g) => g.campaignId === "gymshark")!;
    expect(nutrico.slots).toHaveLength(3);
    expect(gymshark.slots).toHaveLength(2);

    // gymshark sorts first → offset 0 → 12:00 local; nutrico → offset 15 → 12:15.
    expect(instantToLocal(gymshark.slots[0], PROFILE.timezone).min).toBe(720);
    expect(instantToLocal(nutrico.slots[0], PROFILE.timezone).min).toBe(735);

    // 12:00 PDT == 19:00Z (DST-correct materialization).
    expect(gymshark.slots[0].toISOString()).toBe("2026-07-08T19:00:00.000Z");

    // Per-brand 2h cadence preserved.
    const gap =
      gymshark.slots[1].getTime() - gymshark.slots[0].getTime();
    expect(gap).toBe(120 * 60_000);

    // The two campaigns' first slots stay ≥ VA_MIN_GAP apart.
    const cross = Math.abs(
      gymshark.slots[0].getTime() - nutrico.slots[0].getTime(),
    );
    expect(cross).toBe(VA_MIN_GAP * 60_000);
  });

  it("onBrandApproval fills the first doable slot today (jitter deterministic)", () => {
    const grids = buildDayGrids(PROFILE, CAMPAIGNS, DATE);
    const now = new Date("2026-07-08T18:00:00.000Z"); // 11:00 PDT, before shift

    const pick = onBrandApproval({
      campaignId: "gymshark",
      videoId: "vid-abc",
      grids,
      placedTimesUtc: [],
      lastPostOnAccountUtc: null,
      nowUtc: now,
      profile: PROFILE,
    });

    // First slot is 19:00Z; jitter is ±3 min, deterministic.
    const firstSlot = grids.find((g) => g.campaignId === "gymshark")!.slots[0];
    const delta = Math.abs(pick.getTime() - firstSlot.getTime());
    expect(delta).toBeLessThanOrEqual(3 * 60_000);

    const again = onBrandApproval({
      campaignId: "gymshark",
      videoId: "vid-abc",
      grids,
      placedTimesUtc: [],
      lastPostOnAccountUtc: null,
      nowUtc: now,
      profile: PROFILE,
    });
    expect(again.getTime()).toBe(pick.getTime()); // same videoId → same jitter
  });

  it("onBrandApproval rolls to the next working day when nothing fits today", () => {
    const grids = buildDayGrids(PROFILE, CAMPAIGNS, DATE);
    // now is after every slot today → all fail the warmup cutoff.
    const now = new Date("2026-07-09T04:00:00.000Z"); // ~21:00 PDT same day

    const pick = onBrandApproval({
      campaignId: "gymshark",
      videoId: "vid-xyz",
      grids,
      placedTimesUtc: [],
      lastPostOnAccountUtc: null,
      nowUtc: now,
      profile: PROFILE,
    });

    const local = instantToLocal(pick, PROFILE.timezone);
    // Next calendar day, first-slot wall time (720) ± jitter.
    expect(local.cal.day).toBe(9);
    expect(Math.abs(local.min - 720)).toBeLessThanOrEqual(3);
  });

  it("capacityGuard reports usable vs required minutes", () => {
    const report = capacityGuard(PROFILE, CAMPAIGNS);
    // 8h shift − 30m lunch = 450 usable; (3+2) × 15 = 75 required.
    expect(report.usableMinutes).toBe(450);
    expect(report.requiredMinutes).toBe(75);
    expect(report.ok).toBe(true);

    // Overloaded VA → not ok.
    const heavy: CampaignSlot[] = Array.from({ length: 40 }, (_, i) => ({
      campaignId: `c${i}`,
      creatorId: "x",
      dailyVideos: 3,
      intervalMin: 120,
      accountKey: `acct-${i}`,
    }));
    expect(capacityGuard(PROFILE, heavy).ok).toBe(false);
  });
});
