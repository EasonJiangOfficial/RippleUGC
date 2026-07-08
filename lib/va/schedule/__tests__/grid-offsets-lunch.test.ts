/**
 * grid-offsets-lunch.test.ts — adversarial coverage of `buildDayGrids`
 * (§2.2 A / §2.3 worked example).
 *
 * Focus: the exact §2.3 slot grids as a fixture (VA shift 12:00–20:00 local,
 * lunch 15:00–15:30, interval 120, 5 campaigns across 3 students), distinct
 * per-campaign phase offsets (0/15/30/45/60), the global ≥ VA_MIN_GAP stagger
 * invariant, break-skip (VoltEnergy 15:00 → out of lunch), overflow past shift
 * end → next day, and the degenerate inputs (empty list, single campaign,
 * dailyVideos = 0).
 *
 * UTC oracle is INDEPENDENT of the module: America/Los_Angeles on 2026-07-08
 * is PDT (fixed UTC−7 all day — no DST transition), so a local wall-minute `m`
 * on day `d` maps to  Date.UTC(2026, 6, 8 + d) + (m + 420) * 60_000.  This is
 * derived by hand (not via the module's tz code) so the tests actually pin the
 * DST-correct materialization rather than tautologically echoing it.
 */

import { describe, it, expect } from "vitest";
import {
  buildDayGrids,
  instantToLocal,
  VA_MIN_GAP,
  type VaShiftProfile,
  type CampaignSlot,
  type CampaignDayGrid,
} from "@/lib/va/schedule";

// ─── Fixture: the owner's §2.3 scenario ──────────────────────────────────────

const TZ = "America/Los_Angeles";

// VA shift 12:00–20:00 local, lunch 15:00–15:30.
const PROFILE: VaShiftProfile = {
  timezone: TZ,
  shiftStartMin: 720, // 12:00
  shiftEndMin: 1200, // 20:00
  breaks: [{ startMin: 900, endMin: 930 }], // 15:00–15:30
  vaMinGapMin: VA_MIN_GAP, // 15
  warmupPreMin: 10,
  warmupPostMin: 5,
};

const DATE = "2026-07-08"; // summer → PDT (UTC−7), DST-stable all day
const PDT_OFFSET_MIN = 420; // add 7h to a local wall-minute to reach UTC

/** Independent UTC oracle: local wall-minute `m` on (DATE + dayOffset). */
function expectUtcMs(localMin: number, dayOffset = 0): number {
  return Date.UTC(2026, 6, 8 + dayOffset) + (localMin + PDT_OFFSET_MIN) * 60_000;
}

// Students sort creator-jake < creator-mia < creator-sam; within each student
// the campaignId prefix (camp-1 … camp-5) fixes the intended offset order, so
// the internal (creatorId, campaignId) sort assigns offsets 0/15/30/45/60.
const jake = "creator-jake";
const mia = "creator-mia";
const sam = "creator-sam";

const NUTRICO: CampaignSlot = { campaignId: "camp-1-nutrico", creatorId: jake, dailyVideos: 3, intervalMin: 120, accountKey: "acct-nutrico" };
const GYMSHARK: CampaignSlot = { campaignId: "camp-2-gymshark", creatorId: jake, dailyVideos: 2, intervalMin: 120, accountKey: "acct-gymshark" };
const GLOWSKIN: CampaignSlot = { campaignId: "camp-3-glowskin", creatorId: mia, dailyVideos: 3, intervalMin: 120, accountKey: "acct-glowskin" };
const FITFUEL: CampaignSlot = { campaignId: "camp-4-fitfuel", creatorId: mia, dailyVideos: 2, intervalMin: 120, accountKey: "acct-fitfuel" };
const VOLT: CampaignSlot = { campaignId: "camp-5-volt", creatorId: sam, dailyVideos: 3, intervalMin: 120, accountKey: "acct-volt" };

const FIXTURE: readonly CampaignSlot[] = [NUTRICO, GYMSHARK, GLOWSKIN, FITFUEL, VOLT];

// ─── Test helpers ─────────────────────────────────────────────────────────────

function gridFor(grids: readonly CampaignDayGrid[], id: string): CampaignDayGrid {
  const g = grids.find((x) => x.campaignId === id);
  if (!g) throw new Error(`no grid for ${id}`);
  return g;
}

function times(slots: readonly Date[]): number[] {
  return slots.map((s) => s.getTime());
}

function expectMs(localMins: number[]): number[] {
  return localMins.map((m) => expectUtcMs(m));
}

// ─── §2.3 exact fixture: each campaign's grid ────────────────────────────────

describe("buildDayGrids — §2.3 worked example (exact grids)", () => {
  it("NutriCo (Jake, offset 0) → 12:00, 14:00, 16:00 UTC-materialized", () => {
    const grids = buildDayGrids(PROFILE, FIXTURE, DATE);
    const nutrico = gridFor(grids, NUTRICO.campaignId);
    // Independent UTC oracle, not instantToLocal — pins DST materialization.
    expect(times(nutrico.slots)).toEqual(expectMs([720, 840, 960]));
    // First slot literally 12:00 PDT == 19:00Z.
    expect(nutrico.slots[0].toISOString()).toBe("2026-07-08T19:00:00.000Z");
  });

  it("GymShark (Jake, offset +15) → 12:15, 14:15", () => {
    const grids = buildDayGrids(PROFILE, FIXTURE, DATE);
    const g = gridFor(grids, GYMSHARK.campaignId);
    expect(times(g.slots)).toEqual(expectMs([735, 855]));
  });

  it("GlowSkin (Mia, offset +30) → 12:30, 14:30, 16:30", () => {
    const grids = buildDayGrids(PROFILE, FIXTURE, DATE);
    const g = gridFor(grids, GLOWSKIN.campaignId);
    expect(times(g.slots)).toEqual(expectMs([750, 870, 990]));
  });

  it("FitFuel (Mia, offset +45) → 12:45, 14:45", () => {
    const grids = buildDayGrids(PROFILE, FIXTURE, DATE);
    const g = gridFor(grids, FITFUEL.campaignId);
    expect(times(g.slots)).toEqual(expectMs([765, 885]));
  });

  it("VoltEnergy (Sam, offset +60) → 13:00, 15:30 (out of lunch), 17:00", () => {
    // §2.3: 13:00, 15:00→(lunch push), 17:00. The base cadence is
    // windowStart+offset+k*interval = 780, 900, 1020. k=1 (900=15:00) lands in
    // lunch [900,930) and is pushed to the break end 930 (=15:30), which is
    // already ≥15 min clear of every neighbour, so the deterministic value is
    // 15:30 (the table's "15:35" is a hand-rounded approximation). k=2 stays
    // base-anchored at 1020 (=17:00) per the contract
    //   slot_k = windowStart + offset_i + k*intervalMin
    // — it must NOT re-anchor to the pushed 15:30 slot.
    const grids = buildDayGrids(PROFILE, FIXTURE, DATE);
    const g = gridFor(grids, VOLT.campaignId);
    expect(times(g.slots)).toEqual(expectMs([780, 930, 1020]));
  });
});

// ─── Phase-offset & stagger invariants ───────────────────────────────────────

describe("buildDayGrids — offsets & global stagger", () => {
  it("assigns distinct phase offsets 0/15/30/45/60 to the first slot of each brand", () => {
    const grids = buildDayGrids(PROFILE, FIXTURE, DATE);
    // Sorted order = (creatorId, campaignId) = the FIXTURE order here.
    const firstMin = (id: string) =>
      instantToLocal(gridFor(grids, id).slots[0], TZ).min;
    expect(firstMin(NUTRICO.campaignId)).toBe(720); // offset 0
    expect(firstMin(GYMSHARK.campaignId)).toBe(735); // offset 15
    expect(firstMin(GLOWSKIN.campaignId)).toBe(750); // offset 30
    expect(firstMin(FITFUEL.campaignId)).toBe(765); // offset 45
    expect(firstMin(VOLT.campaignId)).toBe(780); // offset 60
  });

  it("keeps every pair of same-day slots ≥ VA_MIN_GAP apart (no two warmups collide)", () => {
    const grids = buildDayGrids(PROFILE, FIXTURE, DATE);
    const all = grids.flatMap((g) => g.slots.map((s) => s.getTime()));
    all.sort((a, b) => a - b);
    let minGapMs = Infinity;
    for (let i = 1; i < all.length; i += 1) {
      minGapMs = Math.min(minGapMs, all[i] - all[i - 1]);
    }
    // 13 posts across 5 brands; the tightest pair is exactly VA_MIN_GAP.
    expect(all).toHaveLength(13);
    expect(minGapMs).toBeGreaterThanOrEqual(VA_MIN_GAP * 60_000);
    // And the tightest pair is exactly 15 min (the offset spacing) — proves the
    // invariant isn't vacuously true from over-spacing.
    expect(minGapMs).toBe(VA_MIN_GAP * 60_000);
  });

  it("each brand keeps its own 120-min internal cadence (unbroken brands)", () => {
    const grids = buildDayGrids(PROFILE, FIXTURE, DATE);
    for (const id of [NUTRICO.campaignId, GLOWSKIN.campaignId, GYMSHARK.campaignId, FITFUEL.campaignId]) {
      const slots = gridFor(grids, id).slots;
      for (let k = 1; k < slots.length; k += 1) {
        expect(slots[k].getTime() - slots[k - 1].getTime()).toBe(120 * 60_000);
      }
    }
  });
});

// ─── Break-skip (lunch) ───────────────────────────────────────────────────────

describe("buildDayGrids — skipBreaks (lunch)", () => {
  it("pushes VoltEnergy's 15:00 slot OUT of the lunch window and keeps it ≥15 min clear", () => {
    const grids = buildDayGrids(PROFILE, FIXTURE, DATE);
    const volt = gridFor(grids, VOLT.campaignId);
    const pushed = volt.slots[1];
    const min = instantToLocal(pushed, TZ).min;

    // Not inside lunch [900, 930).
    expect(min < 900 || min >= 930).toBe(true);
    // Landed AT the break end (deterministic: 930 = 15:30), not before it.
    expect(min).toBeGreaterThanOrEqual(930);

    // ≥ VA_MIN_GAP clear of every OTHER slot in the whole day (all brands).
    const others = grids
      .flatMap((g) => g.slots)
      .filter((s) => s.getTime() !== pushed.getTime())
      .map((s) => s.getTime());
    const nearest = Math.min(
      ...others.map((t) => Math.abs(t - pushed.getTime())),
    );
    expect(nearest).toBeGreaterThanOrEqual(VA_MIN_GAP * 60_000);
  });

  it("does not push slots that never touch lunch (NutriCo unchanged)", () => {
    const grids = buildDayGrids(PROFILE, FIXTURE, DATE);
    const nutrico = gridFor(grids, NUTRICO.campaignId);
    // 12:00 / 14:00 / 16:00 — none intersect 15:00–15:30.
    expect(nutrico.slots.map((s) => instantToLocal(s, TZ).min)).toEqual([720, 840, 960]);
  });
});

// ─── Return order vs. internal sort ──────────────────────────────────────────

describe("buildDayGrids — grid order vs. offset order", () => {
  it("returns grids in INPUT order while assigning offsets by (creatorId, campaignId) sort", () => {
    // Scramble the input; offsets must still follow the sorted order.
    const scrambled: readonly CampaignSlot[] = [VOLT, GLOWSKIN, NUTRICO, FITFUEL, GYMSHARK];
    const grids = buildDayGrids(PROFILE, scrambled, DATE);

    // Order preserved as given, NOT re-sorted.
    expect(grids.map((g) => g.campaignId)).toEqual([
      VOLT.campaignId,
      GLOWSKIN.campaignId,
      NUTRICO.campaignId,
      FITFUEL.campaignId,
      GYMSHARK.campaignId,
    ]);

    // Offsets still by sort: VoltEnergy (sorts last) keeps offset 60 → 13:00.
    expect(instantToLocal(gridFor(grids, VOLT.campaignId).slots[0], TZ).min).toBe(780);
    // NutriCo (sorts first) keeps offset 0 → 12:00.
    expect(instantToLocal(gridFor(grids, NUTRICO.campaignId).slots[0], TZ).min).toBe(720);
  });
});

// ─── Overflow past shift end ─────────────────────────────────────────────────

describe("buildDayGrids — overflow past shift end", () => {
  // Single campaign, no lunch, 6 videos @ 120-min interval in an 8h shift:
  // 12:00 14:00 16:00 18:00 20:00 fill day 0 (20:00 == shift end, still fits),
  // then the 6th (would be 22:00) overflows → next day re-anchored at 12:00.
  const OVERFLOW_PROFILE: VaShiftProfile = {
    timezone: TZ,
    shiftStartMin: 720,
    shiftEndMin: 1200,
    breaks: [],
    vaMinGapMin: 15,
    warmupPreMin: 10,
    warmupPostMin: 5,
  };
  const HEAVY: CampaignSlot = {
    campaignId: "camp-overflow",
    creatorId: "creator-o",
    dailyVideos: 6,
    intervalMin: 120,
    accountKey: "acct-o",
  };

  it("rolls the 6th slot onto the next calendar day at the grid start", () => {
    const grids = buildDayGrids(OVERFLOW_PROFILE, [HEAVY], DATE);
    const slots = gridFor(grids, HEAVY.campaignId).slots;
    expect(slots).toHaveLength(6);

    // First five on day 0: 12:00,14:00,16:00,18:00,20:00.
    expect(times(slots.slice(0, 5))).toEqual(
      expectMs([720, 840, 960, 1080, 1200]),
    );

    // Sixth rolls to the next calendar day (July 9), re-anchored at 12:00.
    const sixth = slots[5];
    expect(sixth.getTime()).toBe(expectUtcMs(720, 1));
    const local = instantToLocal(sixth, TZ);
    expect(local.cal.day).toBe(9);
    expect(local.min).toBe(720);

    // Slots stay globally ascending across the day boundary.
    for (let k = 1; k < slots.length; k += 1) {
      expect(slots[k].getTime()).toBeGreaterThan(slots[k - 1].getTime());
    }
  });
});

// ─── Degenerate inputs ───────────────────────────────────────────────────────

describe("buildDayGrids — degenerate inputs", () => {
  it("empty campaign list → empty result", () => {
    expect(buildDayGrids(PROFILE, [], DATE)).toEqual([]);
  });

  it("single campaign → one grid at offset 0", () => {
    const grids = buildDayGrids(PROFILE, [NUTRICO], DATE);
    expect(grids).toHaveLength(1);
    expect(grids[0].campaignId).toBe(NUTRICO.campaignId);
    // Alone → offset 0 → 12:00/14:00/16:00.
    expect(times(grids[0].slots)).toEqual(expectMs([720, 840, 960]));
  });

  it("dailyVideos = 0 → grid present with zero slots (does not consume an offset slot)", () => {
    const zero: CampaignSlot = { ...NUTRICO, campaignId: "camp-0-zero", dailyVideos: 0 };
    const grids = buildDayGrids(PROFILE, [zero, GYMSHARK], DATE);
    const zeroGrid = gridFor(grids, "camp-0-zero");
    expect(zeroGrid.slots).toEqual([]);
    // The non-empty campaign still materializes normally.
    expect(gridFor(grids, GYMSHARK.campaignId).slots.length).toBe(2);
  });
});
