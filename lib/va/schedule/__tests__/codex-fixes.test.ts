/**
 * codex-fixes.test.ts — regression tests for the six Codex-review fixes to the
 * PURE `lib/va/schedule` module. Each `describe` block maps 1:1 to a fix and
 * asserts EXACT values (instants, minute counts, thrown messages), never
 * tolerances — so a regression in the module surfaces, not the test.
 *
 *   FIX 1  capacityGuard phase feasibility (timeFeasible + phaseFeasible)
 *   FIX 2  onBrandApproval next-day fallback must pass the qualification predicate
 *   FIX 3  jitter decided up front; HARD gaps checked against the FINAL instant
 *   FIX 4  capacityGuard / usableWindow merge overlapping breaks (no double-count)
 *   FIX 5  localMinToUtc / zonedWallTimeToUtc throw on nonexistent DST-gap times
 *   FIX 6  0-video campaigns consume no phase offset
 */

import { describe, it, expect } from "vitest";
import {
  buildDayGrids,
  onBrandApproval,
  NoQualifyingSlotError,
  capacityGuard,
  usableWindow,
  jitter,
  localMinToUtc,
  zonedWallTimeToUtc,
  instantToLocal,
  VA_MIN_GAP,
  type VaShiftProfile,
  type CampaignSlot,
  type CampaignDayGrid,
} from "@/lib/va/schedule";

const MIN = 60_000;

/** 12:00–20:00 America/Los_Angeles, 30-min lunch 15:00–15:30. 8h shift. */
const LA_PROFILE: VaShiftProfile = {
  timezone: "America/Los_Angeles",
  shiftStartMin: 720,
  shiftEndMin: 1200,
  breaks: [{ startMin: 900, endMin: 930 }],
  vaMinGapMin: VA_MIN_GAP, // 15
  warmupPreMin: 10,
  warmupPostMin: 5,
};

/** VA shift 12:00–20:00 in UTC (wall minutes == UTC minutes; no DST). */
const UTC_PROFILE: VaShiftProfile = {
  timezone: "UTC",
  shiftStartMin: 720,
  shiftEndMin: 1200,
  breaks: [],
  vaMinGapMin: 15,
  warmupPreMin: 10,
  warmupPostMin: 5,
};

/** A UTC instant on 2026-07-DD at `minFromMidnight`. */
function utc(day: number, minFromMidnight: number): Date {
  const h = Math.floor(minFromMidnight / 60);
  const m = minFromMidnight % 60;
  return new Date(Date.UTC(2026, 6, day, h, m));
}

/** N campaigns each with `dailyVideos` videos at a 120-min interval, no lunch. */
function makeCampaigns(
  count: number,
  dailyVideos: number,
  intervalMin = 120,
): CampaignSlot[] {
  return Array.from({ length: count }, (_, i) => ({
    campaignId: `camp-${String(i).padStart(2, "0")}`,
    creatorId: `creator-${i}`,
    dailyVideos,
    intervalMin,
    accountKey: `acct-${i}`,
  }));
}

// ─── FIX 1 — phase feasibility ───────────────────────────────────────────────

describe("FIX 1 — capacityGuard reports phase feasibility", () => {
  it("9 campaigns @ gap15/interval120 are phase-INfeasible (offsets wrap: 9×15=135 > 120)", () => {
    // 1 video each isolates phase from the time budget (9×15=135 ≤ 450 usable).
    const report = capacityGuard(LA_PROFILE, makeCampaigns(9, 1));
    expect(report.timeFeasible).toBe(true); // budget fine …
    expect(report.phaseFeasible).toBe(false); // … but phases collide.
    expect(report.ok).toBe(false); // ok folds phase feasibility.
  });

  it("8 campaigns @ gap15/interval120 are phase-feasible (8×15=120 == interval, boundary ≤)", () => {
    const report = capacityGuard(LA_PROFILE, makeCampaigns(8, 1));
    expect(report.phaseFeasible).toBe(true);
    expect(report.timeFeasible).toBe(true);
    expect(report.ok).toBe(true);
  });

  it("off-by-one on phase: the 9th active campaign is exactly what flips phaseFeasible", () => {
    expect(capacityGuard(LA_PROFILE, makeCampaigns(8, 1)).phaseFeasible).toBe(true);
    expect(capacityGuard(LA_PROFILE, makeCampaigns(9, 1)).phaseFeasible).toBe(false);
  });

  it("the §2.2 capacity numbers still hold for timeFeasible (usable 450 ≥ required 405)", () => {
    const report = capacityGuard(LA_PROFILE, makeCampaigns(9, 3));
    expect(report.usableMinutes).toBe(450);
    expect(report.requiredMinutes).toBe(405);
    expect(report.timeFeasible).toBe(true);
    // …yet the same roster is phase-infeasible, so `ok` is false.
    expect(report.ok).toBe(false);
  });

  it("paused (0-video) campaigns do NOT count toward the phase limit", () => {
    // 8 active + 4 paused: paused ones consume no offset, so still feasible.
    const active = makeCampaigns(8, 1);
    const paused = makeCampaigns(4, 0).map((c) => ({
      ...c,
      campaignId: `paused-${c.campaignId}`,
    }));
    const report = capacityGuard(LA_PROFILE, [...active, ...paused]);
    expect(report.phaseFeasible).toBe(true);
    expect(report.ok).toBe(true);
  });

  it("mixed-interval simulation catches a cross-interval collision the closed form can't", () => {
    // gap 20; interval-30 campaign (offset 0 → 0,30,60) and interval-120
    // campaign (offset 20 → 20,140,260). Raw minutes 0,20,30,… → 30−20=10 < 20.
    const gap20: VaShiftProfile = { ...UTC_PROFILE, vaMinGapMin: 20 };
    const mixed: CampaignSlot[] = [
      { campaignId: "camp-a", creatorId: "c", dailyVideos: 3, intervalMin: 30, accountKey: "a" },
      { campaignId: "camp-b", creatorId: "c", dailyVideos: 3, intervalMin: 120, accountKey: "b" },
    ];
    expect(capacityGuard(gap20, mixed).phaseFeasible).toBe(false);
  });

  it("mixed-interval simulation passes a genuinely collision-free roster", () => {
    // gap 15; interval-60 (offset 0 → 0,60) and interval-120 (offset 15 → 15,135).
    // Raw 0,15,60,135 → min diff 15 == gap → feasible.
    const mixed: CampaignSlot[] = [
      { campaignId: "camp-a", creatorId: "c", dailyVideos: 2, intervalMin: 60, accountKey: "a" },
      { campaignId: "camp-b", creatorId: "c", dailyVideos: 2, intervalMin: 120, accountKey: "b" },
    ];
    expect(capacityGuard(UTC_PROFILE, mixed).phaseFeasible).toBe(true);
  });
});

// ─── FIX 2 — next-day fallback must qualify ──────────────────────────────────

describe("FIX 2 — next-day fallback runs the qualification predicate", () => {
  it("skips an OCCUPIED next-day slot and lands on a later qualifying one", () => {
    // Single grid slot today (07-08 12:00). `now` is late, so today fails warmup.
    // A placed time sits EXACTLY on the next-day 12:00, so day+1 fails the VA
    // gap and the result must roll to day+2 — never the occupied 12:00.
    expect(jitter("vid-3")).toBe(0); // isolate the fallback logic (no jitter).
    const grid: CampaignDayGrid = { campaignId: "c1", slots: [utc(8, 720)] };
    const result = onBrandApproval({
      campaignId: "c1",
      videoId: "vid-3",
      grids: [grid],
      placedTimesUtc: [utc(9, 720)], // occupies next-day 12:00 exactly
      lastPostOnAccountUtc: null,
      nowUtc: utc(8, 1300), // 21:40 today → every today-slot warmup has started
      profile: UTC_PROFILE,
    });
    expect(result.getTime()).toBe(utc(10, 720).getTime()); // day+2 12:00
    expect(result.getTime()).not.toBe(utc(9, 720).getTime()); // NOT the occupied slot
  });

  it("the OLD blind fallback would have collided — proven by the placed-time distance", () => {
    const grid: CampaignDayGrid = { campaignId: "c1", slots: [utc(8, 720)] };
    const result = onBrandApproval({
      campaignId: "c1",
      videoId: "vid-3",
      grids: [grid],
      placedTimesUtc: [utc(9, 720)],
      lastPostOnAccountUtc: null,
      nowUtc: utc(8, 1300),
      profile: UTC_PROFILE,
    });
    // The result clears the VA gap vs the placed next-day time (would be 0 if it
    // had blindly returned the next-day 12:00).
    const gapToPlaced = Math.abs(result.getTime() - utc(9, 720).getTime());
    expect(gapToPlaced).toBeGreaterThanOrEqual(VA_MIN_GAP * MIN);
  });

  it("THROWS NoQualifyingSlotError when the whole horizon is exhausted (re-gate #2)", () => {
    // The campaign's single daily slot is occupied by a placed post on EVERY day
    // across the 14-day horizon, so no day qualifies. The scheduler must fail
    // loudly rather than silently return the last (occupied) slot.
    const grid: CampaignDayGrid = { campaignId: "c1", slots: [utc(8, 720)] };
    const placedTimesUtc = Array.from({ length: 20 }, (_, d) => utc(8 + d, 720));
    expect(() =>
      onBrandApproval({
        campaignId: "c1",
        videoId: "vid-3", // jitter 0 → each day's slot lands exactly on a placed time
        grids: [grid],
        placedTimesUtc,
        lastPostOnAccountUtc: null,
        nowUtc: utc(8, 600), // 10:00 — today's slot is still warmable, just occupied
        profile: UTC_PROFILE,
      }),
    ).toThrow(NoQualifyingSlotError);
  });
});

// ─── FIX 3 — jitter vs the HARD same-account gap ─────────────────────────────

describe("FIX 3 — HARD gaps are enforced against the final (jittered) instant", () => {
  it("a −3-min jitter on a slot exactly 120 min after lastPost is rejected (would be 117)", () => {
    expect(jitter("vid-0")).toBe(-3); // final = base − 3 min.
    const grid: CampaignDayGrid = {
      campaignId: "c1",
      slots: [utc(8, 720), utc(8, 840)], // 12:00, 14:00
    };
    const result = onBrandApproval({
      campaignId: "c1",
      videoId: "vid-0",
      grids: [grid],
      placedTimesUtc: [],
      lastPostOnAccountUtc: utc(8, 600), // 10:00 → 12:00 is exactly +120 min
      nowUtc: utc(8, 60), // early: warmup never constrains
      profile: UTC_PROFILE,
    });
    // 12:00 base is +120 (ok pre-jitter) but final 11:57 is only 117 min → HARD
    // reject. Falls through to 14:00 → final 13:57, a full 237 min from lastPost.
    expect(result.getTime()).toBe(utc(8, 840).getTime() - 3 * MIN); // 13:57
    expect(result.getTime()).not.toBe(utc(8, 720).getTime() - 3 * MIN); // NOT 11:57
    // The invariant the fix protects: FINAL instant ≥ 120 min from lastPost.
    expect(Math.abs(result.getTime() - utc(8, 600).getTime())).toBeGreaterThanOrEqual(
      120 * MIN,
    );
  });

  it("a +3-min jitter does NOT loosen the VA stagger (still checked against base)", () => {
    // Regression guard: base must clear the 15-min VA gap; the +3 jitter is not
    // re-validated against it (matches the existing fill-gap-jitter contract).
    expect(jitter("video-200")).toBe(3);
    const grid: CampaignDayGrid = { campaignId: "c1", slots: [utc(8, 720)] };
    const result = onBrandApproval({
      campaignId: "c1",
      videoId: "video-200",
      grids: [grid],
      placedTimesUtc: [utc(8, 735)], // exactly 15 min from base 12:00 → passes
      lastPostOnAccountUtc: null,
      nowUtc: utc(8, 60),
      profile: UTC_PROFILE,
    });
    expect(result.getTime()).toBe(utc(8, 720).getTime() + 3 * MIN); // 12:03
  });
});

// ─── FIX 4 — merge overlapping breaks ────────────────────────────────────────

describe("FIX 4 — overlapping breaks are merged before subtracting usable minutes", () => {
  it("breaks [900-960],[930-990] on shift 720-1200 → usable 390 (union 90), not 360", () => {
    const profile: VaShiftProfile = {
      ...UTC_PROFILE,
      breaks: [
        { startMin: 900, endMin: 960 },
        { startMin: 930, endMin: 990 },
      ],
    };
    const report = capacityGuard(profile, []);
    expect(report.usableMinutes).toBe(390); // 480 − union(90)
    expect(report.usableMinutes).not.toBe(360); // NOT 60+60 double-counted
  });

  it("usableWindow returns the merged union interval, not the two raw breaks", () => {
    const profile: VaShiftProfile = {
      ...UTC_PROFILE,
      breaks: [
        { startMin: 900, endMin: 960 },
        { startMin: 930, endMin: 990 },
      ],
    };
    const win = usableWindow(profile, "2026-07-08");
    expect(win.breaks).toEqual([{ startMin: 900, endMin: 990 }]);
  });

  it("adjacent (touching) breaks [900-930],[930-960] merge into one 60-min block", () => {
    const profile: VaShiftProfile = {
      ...UTC_PROFILE,
      breaks: [
        { startMin: 900, endMin: 930 },
        { startMin: 930, endMin: 960 },
      ],
    };
    expect(capacityGuard(profile, []).usableMinutes).toBe(420); // 480 − 60
    expect(usableWindow(profile, "2026-07-08").breaks).toEqual([
      { startMin: 900, endMin: 960 },
    ]);
  });

  it("still subtracts non-overlapping breaks independently (no over-merge)", () => {
    const profile: VaShiftProfile = {
      ...UTC_PROFILE,
      breaks: [
        { startMin: 780, endMin: 810 }, // 30
        { startMin: 1000, endMin: 1050 }, // 50
      ],
    };
    expect(capacityGuard(profile, []).usableMinutes).toBe(400); // 480 − 80
  });
});

// ─── FIX 5 — nonexistent DST-gap local time throws ───────────────────────────

describe("FIX 5 — nonexistent spring-forward local time is rejected", () => {
  const LA = "America/Los_Angeles";
  const springForward = { year: 2026, month: 3, day: 8 }; // 02:00 → 03:00 PDT

  it("localMinToUtc(02:30, LA) on the spring-forward day throws a clear error", () => {
    // 02:30 = minute 150 does not exist (clocks jump 02:00 → 03:00).
    expect(() => localMinToUtc(springForward, 2 * 60 + 30, LA)).toThrow(
      /nonexistent local time 02:30 in America\/Los_Angeles on 2026-03-08 \(DST spring-forward gap\)/,
    );
  });

  it("zonedWallTimeToUtc(02:30, LA) throws with the same guard", () => {
    expect(() => zonedWallTimeToUtc(springForward, 2, 30, LA)).toThrow(
      /nonexistent local time 02:30/,
    );
  });

  it("a normal noon time on the SAME day does NOT throw (resolves to 19:00Z PDT)", () => {
    const noon = localMinToUtc(springForward, 12 * 60, LA);
    expect(noon.toISOString()).toBe("2026-03-08T19:00:00.000Z");
  });

  it("an ambiguous fall-back time does NOT throw — resolves to the EARLIER occurrence", () => {
    // 2026-11-01 01:30 occurs twice (02:00 PDT → 01:00 PST). No throw; the
    // two-pass picks the earlier (PDT) occurrence = 08:30Z.
    const t = localMinToUtc({ year: 2026, month: 11, day: 1 }, 1 * 60 + 30, LA);
    expect(t.toISOString()).toBe("2026-11-01T08:30:00.000Z");
  });

  it("pilot daytime slots are unaffected — buildDayGrids over the gap day still works", () => {
    const campaigns = makeCampaigns(1, 1);
    const grids = buildDayGrids(LA_PROFILE, campaigns, "2026-03-08");
    // 12:00 PDT on the spring-forward day = 19:00Z (no gap in the 12:00–20:00 shift).
    expect(grids[0].slots[0].toISOString()).toBe("2026-03-08T19:00:00.000Z");
  });
});

// ─── FIX 6 — 0-video campaigns steal no phase offset ─────────────────────────

describe("FIX 6 — paused (0-video) campaigns consume no offset", () => {
  const DATE = "2026-07-08"; // PDT, DST-stable

  it("[a(dv0), b(dv1)] same creator → b gets offset 0 (12:00), a returns empty slots", () => {
    const a: CampaignSlot = { campaignId: "camp-a", creatorId: "c", dailyVideos: 0, intervalMin: 120, accountKey: "aa" };
    const b: CampaignSlot = { campaignId: "camp-b", creatorId: "c", dailyVideos: 1, intervalMin: 120, accountKey: "bb" };
    const grids = buildDayGrids(LA_PROFILE, [a, b], DATE);

    const gridA = grids.find((g) => g.campaignId === "camp-a")!;
    const gridB = grids.find((g) => g.campaignId === "camp-b")!;

    // a: empty grid (still present, in input order).
    expect(grids.map((g) => g.campaignId)).toEqual(["camp-a", "camp-b"]);
    expect(gridA.slots).toEqual([]);

    // b: offset 0 → 12:00 local (NOT 12:15 that the paused campaign would steal).
    expect(gridB.slots).toHaveLength(1);
    expect(instantToLocal(gridB.slots[0], LA_PROFILE.timezone).min).toBe(720);
    expect(gridB.slots[0].toISOString()).toBe("2026-07-08T19:00:00.000Z");
    expect(instantToLocal(gridB.slots[0], LA_PROFILE.timezone).min).not.toBe(735);
  });

  it("a paused campaign between two active ones does not shift either active phase", () => {
    // sorted: pause < x < y; active offsets must be x=0 (12:00), y=15 (12:15).
    const pause: CampaignSlot = { campaignId: "camp-0-pause", creatorId: "c", dailyVideos: 0, intervalMin: 120, accountKey: "p" };
    const x: CampaignSlot = { campaignId: "camp-1-x", creatorId: "c", dailyVideos: 1, intervalMin: 120, accountKey: "x" };
    const y: CampaignSlot = { campaignId: "camp-2-y", creatorId: "c", dailyVideos: 1, intervalMin: 120, accountKey: "y" };
    const grids = buildDayGrids(LA_PROFILE, [pause, x, y], DATE);

    const min = (id: string) =>
      instantToLocal(grids.find((g) => g.campaignId === id)!.slots[0], LA_PROFILE.timezone).min;
    expect(grids.find((g) => g.campaignId === "camp-0-pause")!.slots).toEqual([]);
    expect(min("camp-1-x")).toBe(720); // offset 0 — would be 735 if pause stole it
    expect(min("camp-2-y")).toBe(735); // offset 15
  });
});
