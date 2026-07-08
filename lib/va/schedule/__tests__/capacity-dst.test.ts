/**
 * capacity-dst.test.ts — adversarial tests for `capacityGuard` (§2.2 capacity
 * budget) and the DST two-pass correctness of `buildDayGrids` / `onBrandApproval`.
 *
 * These assert EXACT usable/required minutes and EXACT UTC instants across US
 * spring-forward (2026-03-08, PST→PDT) and fall-back (2026-11-01, PDT→PST)
 * transitions in America/Los_Angeles. A wrong offset, a hand-rolled UTC math,
 * or a non-DST-aware next-day re-anchor will FAIL these — not just "throw".
 *
 * Expected instants were computed independently against Intl.DateTimeFormat and
 * are pinned as literals so a regression in the module (not the test) surfaces.
 */

import { describe, it, expect } from "vitest";
import {
  buildDayGrids,
  onBrandApproval,
  capacityGuard,
  VA_MIN_GAP,
  type VaShiftProfile,
  type CampaignSlot,
  type CampaignDayGrid,
} from "@/lib/va/schedule";

// ─── Fixtures ────────────────────────────────────────────────────────────────

/** 12:00–20:00 America/Los_Angeles, 30-min lunch 15:00–15:30. 8h shift. */
const LA_PROFILE: VaShiftProfile = {
  timezone: "America/Los_Angeles",
  shiftStartMin: 12 * 60, // 720
  shiftEndMin: 20 * 60, // 1200
  breaks: [{ startMin: 15 * 60, endMin: 15 * 60 + 30 }], // 900–930
  vaMinGapMin: VA_MIN_GAP, // 15
  warmupPreMin: 10,
  warmupPostMin: 5,
};

/** Build N distinct campaigns each with `dailyVideos` videos (2h interval). */
function makeCampaigns(count: number, dailyVideos: number): CampaignSlot[] {
  return Array.from({ length: count }, (_, i) => ({
    campaignId: `camp-${String(i).padStart(2, "0")}`,
    creatorId: `creator-${String(i % 3)}`,
    dailyVideos,
    intervalMin: 120,
    accountKey: `acct-${i}`,
  }));
}

const iso = (d: Date): string => d.toISOString();

// ─── capacityGuard (§2.2) ────────────────────────────────────────────────────

describe("capacityGuard — §2.2 posts-per-shift budget", () => {
  it("the §2.2 worked example fits on TIME (450 usable ≥ 405 required) but is PHASE-infeasible", () => {
    // 9 campaigns (3×3) each 3 videos → 27 posts × 15 min = 405 min required.
    const campaigns = makeCampaigns(9, 3);
    const report = capacityGuard(LA_PROFILE, campaigns);

    // §2.2 capacity numbers still hold, and time feasibility passes …
    // shift 480 min − 30 min lunch = 450 usable.
    expect(report.usableMinutes).toBe(450);
    expect(report.requiredMinutes).toBe(405);
    expect(report.timeFeasible).toBe(true);

    // … but 9 campaigns × 15-min gap = 135 > 120-min interval, so the distinct
    // offsets WRAP: campaign 8 (offset 120) shares campaign 0's phase and the
    // two collide every cycle. FIX 1 catches this — the §2.2 "27 posts fit"
    // roster was falsely advertised as fully OK; `ok` now folds phase.
    expect(report.phaseFeasible).toBe(false);
    expect(report.ok).toBe(false);
  });

  it("4 videos each OVERFLOWS the shift: 36 posts × 15 = 540 > 450 ⇒ ok:false", () => {
    const campaigns = makeCampaigns(9, 4);
    const report = capacityGuard(LA_PROFILE, campaigns);

    expect(report.usableMinutes).toBe(450);
    expect(report.requiredMinutes).toBe(540);
    expect(report.ok).toBe(false);
  });

  it("boundary: required EXACTLY equals usable ⇒ ok:true (<=, not <)", () => {
    // 30 videos × 15 = 450 == usable 450.
    const report = capacityGuard(LA_PROFILE, [
      { ...makeCampaigns(1, 30)[0], campaignId: "exact" },
    ]);
    expect(report.requiredMinutes).toBe(450);
    expect(report.usableMinutes).toBe(450);
    expect(report.ok).toBe(true);
  });

  it("off-by-one: one video over the budget flips ok to false", () => {
    // 31 videos × 15 = 465 > 450.
    const report = capacityGuard(LA_PROFILE, [
      { ...makeCampaigns(1, 31)[0], campaignId: "over" },
    ]);
    expect(report.requiredMinutes).toBe(465);
    expect(report.usableMinutes).toBe(450);
    expect(report.ok).toBe(false);
  });

  it("negative dailyVideos are clamped to 0, never subtracted from the total", () => {
    const campaigns: CampaignSlot[] = [
      { campaignId: "pos", creatorId: "c0", dailyVideos: 3, intervalMin: 120, accountKey: "a" },
      { campaignId: "neg", creatorId: "c1", dailyVideos: -5, intervalMin: 120, accountKey: "b" },
    ];
    const report = capacityGuard(LA_PROFILE, campaigns);
    // Only the 3 positive videos count: 3 × 15 = 45. The −5 must NOT reduce it.
    expect(report.requiredMinutes).toBe(45);
    expect(report.ok).toBe(true);
  });

  it("breaks are clamped to the shift on BOTH ends before subtracting", () => {
    const profile: VaShiftProfile = {
      ...LA_PROFILE,
      breaks: [
        { startMin: 600, endMin: 780 }, // 10:00–13:00 → clamp to 720–780 = 60
        { startMin: 1150, endMin: 1300 }, // 19:10–21:40 → clamp to 1150–1200 = 50
      ],
    };
    const report = capacityGuard(profile, []);
    // shift 480 − (60 + 50) = 370.
    expect(report.usableMinutes).toBe(370);
    expect(report.requiredMinutes).toBe(0);
    expect(report.ok).toBe(true);
  });

  it("requiredMinutes scales with vaMinGapMin (config knob), not a hardcoded 15", () => {
    const profile: VaShiftProfile = { ...LA_PROFILE, vaMinGapMin: 20 };
    const report = capacityGuard(profile, makeCampaigns(1, 3));
    expect(report.requiredMinutes).toBe(60); // 3 × 20
    expect(report.usableMinutes).toBe(450);
  });

  it("no campaigns ⇒ zero required, trivially ok", () => {
    const report = capacityGuard(LA_PROFILE, []);
    expect(report.requiredMinutes).toBe(0);
    expect(report.usableMinutes).toBe(450);
    expect(report.ok).toBe(true);
  });
});

// ─── DST: buildDayGrids two-pass correctness ─────────────────────────────────

describe("buildDayGrids — DST-correct UTC materialization", () => {
  const oneCampaign = (dailyVideos: number): CampaignSlot[] => [
    { campaignId: "c1", creatorId: "cr1", dailyVideos, intervalMin: 120, accountKey: "acct" },
  ];

  it("PST day: 12:00 local shift-start → 20:00 UTC (UTC-8)", () => {
    const grids = buildDayGrids(LA_PROFILE, oneCampaign(1), "2026-03-07");
    expect(iso(grids[0].slots[0])).toBe("2026-03-07T20:00:00.000Z");
  });

  it("PDT day (after spring-forward): same 12:00 local → 19:00 UTC (UTC-7)", () => {
    // 2026-03-08 is the spring-forward day; noon is already PDT.
    const grids = buildDayGrids(LA_PROFILE, oneCampaign(1), "2026-03-08");
    expect(iso(grids[0].slots[0])).toBe("2026-03-08T19:00:00.000Z");
  });

  it("spring-forward OVERFLOW: day0 slots are PST, the rolled slot is PDT (19:00Z, not 20:00Z)", () => {
    // 6 videos on 2026-03-07: slots at 720/840/960/1080/1200 fit day0;
    // the 6th (720+6*120=1440 > shiftEnd) rolls to 2026-03-08 shift-start.
    const grids = buildDayGrids(LA_PROFILE, oneCampaign(6), "2026-03-07");
    const got = grids[0].slots.map(iso);
    expect(got).toEqual([
      "2026-03-07T20:00:00.000Z", // 12:00 PST
      "2026-03-07T22:00:00.000Z", // 14:00 PST
      "2026-03-08T00:00:00.000Z", // 16:00 PST
      "2026-03-08T02:00:00.000Z", // 18:00 PST
      "2026-03-08T04:00:00.000Z", // 20:00 PST
      "2026-03-08T19:00:00.000Z", // overflow → 12:00 PDT (NOT 20:00Z)
    ]);
    // The load-bearing assertion: the rolled slot honored the +1h DST shift.
    expect(iso(grids[0].slots[5])).not.toBe("2026-03-08T20:00:00.000Z");
  });

  it("fall-back OVERFLOW: day0 slots are PDT, the rolled slot is PST (20:00Z, not 19:00Z)", () => {
    // 2026-10-31 is PDT; overflow rolls into 2026-11-01 (fall-back day) → PST.
    const grids = buildDayGrids(LA_PROFILE, oneCampaign(6), "2026-10-31");
    const got = grids[0].slots.map(iso);
    expect(got).toEqual([
      "2026-10-31T19:00:00.000Z", // 12:00 PDT
      "2026-10-31T21:00:00.000Z", // 14:00 PDT
      "2026-10-31T23:00:00.000Z", // 16:00 PDT
      "2026-11-01T01:00:00.000Z", // 18:00 PDT
      "2026-11-01T03:00:00.000Z", // 20:00 PDT
      "2026-11-01T20:00:00.000Z", // overflow → 12:00 PST (NOT 19:00Z)
    ]);
    expect(iso(grids[0].slots[5])).not.toBe("2026-11-01T19:00:00.000Z");
  });

  it("is not LA-hardcoded: America/New_York spring-forward resolves independently", () => {
    // NY shift 09:00 local; 2026-03-08 noon is EDT (UTC-4), morning start EDT.
    const ny: VaShiftProfile = {
      ...LA_PROFILE,
      timezone: "America/New_York",
      shiftStartMin: 9 * 60, // 540
      shiftEndMin: 17 * 60,
    };
    const grids = buildDayGrids(ny, oneCampaign(1), "2026-03-08");
    // 09:00 on 2026-03-08 is after the 02:00→03:00 jump → EDT (UTC-4) → 13:00Z.
    expect(iso(grids[0].slots[0])).toBe("2026-03-08T13:00:00.000Z");
    // The day before, same wall time is EST (UTC-5) → 14:00Z.
    const prev = buildDayGrids(ny, oneCampaign(1), "2026-03-07");
    expect(iso(prev[0].slots[0])).toBe("2026-03-07T14:00:00.000Z");
  });
});

// ─── DST: onBrandApproval next-day rollover ──────────────────────────────────

describe("onBrandApproval — next-day rollover is DST-correct", () => {
  it("rolls a stale grid to the SAME local wall-time next day across spring-forward", () => {
    // Single-slot grid: 2026-03-07 12:00 PST = 20:00Z. "now" is well past it,
    // so nothing qualifies today → roll to 2026-03-08 12:00 PDT = 19:00Z.
    const grid: CampaignDayGrid = {
      campaignId: "roll",
      slots: [new Date("2026-03-07T20:00:00.000Z")],
    };
    const result = onBrandApproval({
      campaignId: "roll",
      videoId: "jit0", // djb2 jitter = 0, isolates the DST math
      grids: [grid],
      placedTimesUtc: [],
      lastPostOnAccountUtc: null,
      nowUtc: new Date("2026-03-07T21:00:00.000Z"), // after the only slot
      profile: LA_PROFILE,
    });
    // Same wall clock (12:00) one day later, DST-adjusted: 19:00Z NOT 20:00Z.
    expect(iso(result)).toBe("2026-03-08T19:00:00.000Z");
    expect(iso(result)).not.toBe("2026-03-08T20:00:00.000Z");
  });

  it("rollover applies deterministic jitter LAST (same videoId ⇒ identical instant)", () => {
    const grid: CampaignDayGrid = {
      campaignId: "roll",
      slots: [new Date("2026-03-07T20:00:00.000Z")],
    };
    const call = (videoId: string): Date =>
      onBrandApproval({
        campaignId: "roll",
        videoId,
        grids: [grid],
        placedTimesUtc: [],
        lastPostOnAccountUtc: null,
        nowUtc: new Date("2026-03-07T21:00:00.000Z"),
        profile: LA_PROFILE,
      });
    // "abc" → jitter +3 min applied to the 19:00Z rollover base.
    expect(iso(call("abc"))).toBe("2026-03-08T19:03:00.000Z");
    // Determinism: same id twice ⇒ identical.
    expect(call("abc").getTime()).toBe(call("abc").getTime());
    // "video-a" → jitter −3 min.
    expect(iso(call("video-a"))).toBe("2026-03-08T18:57:00.000Z");
  });
});
