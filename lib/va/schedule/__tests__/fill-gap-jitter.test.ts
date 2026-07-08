/**
 * fill-gap-jitter.test.ts — adversarial coverage of `onBrandApproval` (§2.2 B):
 * first-free-slot fill, warmup cutoff, VA stagger gap, same-account 120-min gap,
 * next-working-day rollover, and deterministic ±3-min jitter applied LAST.
 *
 * Grids are constructed by hand (UTC timezone) so every expected instant is an
 * exact value, not a tolerance — each test FAILS if the algorithm is wrong.
 * djb2 jitter values were precomputed: "vid-3"/"clipB" → 0, "video-200" → +3,
 * "vid-0" → −3, "vid-1" → −2, "alpha" → +1.
 */

import { describe, it, expect } from "vitest";
import {
  onBrandApproval,
  jitter,
  type VaShiftProfile,
  type CampaignDayGrid,
} from "@/lib/va/schedule";

const MIN = 60_000;

/** A UTC instant on 2026-07-DD at `minFromMidnight` minutes. */
function utc(day: number, minFromMidnight: number): Date {
  const h = Math.floor(minFromMidnight / 60);
  const m = minFromMidnight % 60;
  return new Date(Date.UTC(2026, 6, day, h, m));
}

// VA shift 12:00–20:00 in UTC (no DST → wall minutes == UTC minutes).
const PROFILE: VaShiftProfile = {
  timezone: "UTC",
  shiftStartMin: 720,
  shiftEndMin: 1200,
  breaks: [],
  vaMinGapMin: 15,
  warmupPreMin: 10,
  warmupPostMin: 5,
};

// Campaign "c1" — four slots at 12:00, 14:00, 16:00, 18:00 UTC on the 8th.
const SLOT0 = utc(8, 720);
const SLOT1 = utc(8, 840);
const SLOT2 = utc(8, 960);
const SLOT3 = utc(8, 1080);
function grid(): CampaignDayGrid[] {
  return [{ campaignId: "c1", slots: [SLOT0, SLOT1, SLOT2, SLOT3] }];
}

function call(over: {
  videoId: string;
  now: Date;
  placed?: Date[];
  last?: Date | null;
  campaignId?: string;
  grids?: CampaignDayGrid[];
}): Date {
  return onBrandApproval({
    campaignId: over.campaignId ?? "c1",
    videoId: over.videoId,
    grids: over.grids ?? grid(),
    placedTimesUtc: over.placed ?? [],
    lastPostOnAccountUtc: over.last ?? null,
    nowUtc: over.now,
    profile: PROFILE,
  });
}

describe("onBrandApproval — first free slot", () => {
  it("fills the earliest slot when nothing constrains it (jitter 0)", () => {
    // "vid-3" → jitter 0, so the result is exactly SLOT0.
    const pick = call({ videoId: "vid-3", now: utc(8, 60) });
    expect(pick.toISOString()).toBe(SLOT0.toISOString());
  });

  it("does NOT skip a valid earlier slot for a later one", () => {
    // Adversarial: if the finder returned slots[1] the result would be 14:00.
    const pick = call({ videoId: "clipB", now: utc(8, 60) });
    expect(pick.getTime()).toBe(SLOT0.getTime());
    expect(pick.getTime()).not.toBe(SLOT1.getTime());
  });
});

describe("onBrandApproval — warmup cutoff (s − warmupPre ≥ now + 5)", () => {
  it("skips a slot whose warmup window has already started", () => {
    // now 11:50 → now+5 = 11:55. SLOT0 warmup begins 11:50 (< 11:55) → skip.
    // SLOT1 warmup begins 13:50 (≥ 11:55) → picked. jitter 0 ("clipB").
    const pick = call({ videoId: "clipB", now: utc(8, 710) });
    expect(pick.getTime()).toBe(SLOT1.getTime());
    expect(pick.getTime()).not.toBe(SLOT0.getTime());
  });

  it("keeps a slot at the exact cutoff boundary (>= is inclusive)", () => {
    // now 11:45 → now+5 = 11:50 == SLOT0 warmup start → still fillable.
    const pick = call({ videoId: "clipB", now: utc(8, 705) });
    expect(pick.getTime()).toBe(SLOT0.getTime());
  });

  it("skips two started slots and lands on the first still-warmupable one", () => {
    // now 14:10 → now+5 = 14:15. SLOT0(11:50) & SLOT1(13:50) started; SLOT2
    // warmup 15:50 ≥ 14:15 → picked.
    const pick = call({ videoId: "clipB", now: utc(8, 850) });
    expect(pick.getTime()).toBe(SLOT2.getTime());
  });
});

describe("onBrandApproval — VA stagger gap (≥ vaMinGapMin)", () => {
  it("skips a slot within vaMinGapMin of an already-placed time", () => {
    // placed 12:05 → |12:00 − 12:05| = 5 < 15 → SLOT0 rejected; SLOT1 kept.
    const pick = call({
      videoId: "clipB",
      now: utc(8, 60),
      placed: [utc(8, 725)],
    });
    expect(pick.getTime()).toBe(SLOT1.getTime());
  });

  it("keeps a slot exactly vaMinGapMin away (boundary is inclusive)", () => {
    // placed 11:45 → |12:00 − 11:45| = 15 == gap → SLOT0 still valid.
    const pick = call({
      videoId: "clipB",
      now: utc(8, 60),
      placed: [utc(8, 705)],
    });
    expect(pick.getTime()).toBe(SLOT0.getTime());
  });

  it("checks EVERY placed time, not just the first", () => {
    // placed [16:00, 12:07]: SLOT0 collides with 12:07 (7 < 15) → rejected.
    // SLOT1 14:00 clears both (60/113 min) → picked.
    const pick = call({
      videoId: "clipB",
      now: utc(8, 60),
      placed: [utc(8, 960), utc(8, 727)],
    });
    expect(pick.getTime()).toBe(SLOT1.getTime());
  });
});

describe("onBrandApproval — same-account gap (≥ 120 min)", () => {
  it("skips a slot within 120 min of the last post on the account", () => {
    // lastPost 11:00 → |12:00 − 11:00| = 60 < 120 → SLOT0 rejected.
    // SLOT1 14:00 → 180 ≥ 120 → picked.
    const pick = call({
      videoId: "clipB",
      now: utc(8, 60),
      last: utc(8, 660),
    });
    expect(pick.getTime()).toBe(SLOT1.getTime());
  });

  it("keeps a slot exactly 120 min from the last post (inclusive)", () => {
    // lastPost 10:00 → |12:00 − 10:00| = 120 == gap → SLOT0 valid.
    const pick = call({
      videoId: "clipB",
      now: utc(8, 60),
      last: utc(8, 600),
    });
    expect(pick.getTime()).toBe(SLOT0.getTime());
  });

  it("ignores the same-account gap entirely when lastPost is null", () => {
    const pick = call({ videoId: "clipB", now: utc(8, 60), last: null });
    expect(pick.getTime()).toBe(SLOT0.getTime());
  });

  it("also skips a FUTURE last post within 120 min (absolute distance)", () => {
    // lastPost 13:00 (future) → |12:00 − 13:00| = 60 < 120 → SLOT0 rejected.
    // SLOT1 14:00 → |14:00 − 13:00| = 60 < 120 → rejected too.
    // SLOT2 16:00 → 180 ≥ 120 → picked.
    const pick = call({
      videoId: "clipB",
      now: utc(8, 60),
      last: utc(8, 780),
    });
    expect(pick.getTime()).toBe(SLOT2.getTime());
  });
});

describe("onBrandApproval — next-working-day rollover", () => {
  it("rolls to the first slot's wall time on the next calendar day", () => {
    // now 18:20 → now+5 = 18:25; every slot's warmup already started
    // (last cutoff SLOT3 = 17:50). Falls back to SLOT0 wall-time (12:00) on
    // the 9th. jitter 0 ("vid-3") → exactly 2026-07-09T12:00Z.
    const pick = call({ videoId: "vid-3", now: utc(8, 1100) });
    expect(pick.toISOString()).toBe(utc(9, 720).toISOString());
  });

  it("rolls off the FIRST slot's wall time, not the last slot's", () => {
    // Same exhaustion, but assert the rolled instant is anchored at 12:00,
    // not 18:00 (would be utc(9, 1080) if it used slots[last]).
    const pick = call({ videoId: "vid-3", now: utc(8, 1100) });
    expect(pick.getTime()).not.toBe(utc(9, 1080).getTime());
    expect(pick.getTime()).toBe(utc(9, 720).getTime());
  });

  it("rolls over when the VA stagger pool knocks out every same-day slot", () => {
    // A placed time sits exactly on each slot, so all four fail the gap check
    // (0 < 15) and today is exhausted → rollover to the next day's 12:00.
    const placed = [
      utc(8, 720),
      utc(8, 840),
      utc(8, 960),
      utc(8, 1080),
    ];
    const pick = call({ videoId: "vid-3", now: utc(8, 60), placed });
    // Every same-day slot collides (0 < 15) → rollover to next day 12:00.
    expect(pick.toISOString()).toBe(utc(9, 720).toISOString());
  });
});

describe("onBrandApproval — deterministic jitter applied LAST", () => {
  it("applies a +3 min jitter on top of the chosen base slot", () => {
    // "video-200" → +3. base SLOT0 12:00 → 12:03.
    const pick = call({ videoId: "video-200", now: utc(8, 60) });
    expect(pick.getTime()).toBe(SLOT0.getTime() + 3 * MIN);
  });

  it("applies a −3 min jitter (correct sign)", () => {
    // "vid-0" → −3. base 12:00 → 11:57.
    const pick = call({ videoId: "vid-0", now: utc(8, 60) });
    expect(pick.getTime()).toBe(SLOT0.getTime() - 3 * MIN);
  });

  it("is deterministic — same videoId yields the identical instant", () => {
    const a = call({ videoId: "alpha", now: utc(8, 60) });
    const b = call({ videoId: "alpha", now: utc(8, 60) });
    expect(b.getTime()).toBe(a.getTime());
    // "alpha" → +1, base 12:00 → 12:01.
    expect(a.getTime()).toBe(SLOT0.getTime() + 1 * MIN);
  });

  it("two different videos get different jitter offsets from the same slot", () => {
    const minus = call({ videoId: "vid-0", now: utc(8, 60) }); // −3
    const plus = call({ videoId: "video-200", now: utc(8, 60) }); // +3
    expect(minus.getTime()).not.toBe(plus.getTime());
    expect(plus.getTime() - minus.getTime()).toBe(6 * MIN);
  });

  it("keeps jitter within ±3 min of the base for arbitrary ids", () => {
    for (const id of ["v0", "v4", "gamma", "xxx", "approve-1", "n3"]) {
      const pick = call({ videoId: id, now: utc(8, 60) });
      const delta = Math.abs(pick.getTime() - SLOT0.getTime());
      expect(delta).toBeLessThanOrEqual(3 * MIN);
      // and it must equal exactly base + jitter(id) (not a re-clamp).
      expect(pick.getTime()).toBe(SLOT0.getTime() + jitter(id) * MIN);
    }
  });

  it("applies jitter AFTER collision checks — does NOT re-validate the gap", () => {
    // placed 12:15 → SLOT0 passes the gap (|15| == 15 ok). +3 jitter then
    // pushes the final instant to 12:03, only 12 min from 12:15. The spec
    // says jitter is applied LAST and is NOT re-checked, so the result must
    // still be exactly 12:03, not bumped to a later slot.
    const pick = call({
      videoId: "video-200", // +3
      now: utc(8, 60),
      placed: [utc(8, 735)],
    });
    expect(pick.getTime()).toBe(SLOT0.getTime() + 3 * MIN);
  });
});

describe("onBrandApproval — invalid input", () => {
  it("throws when the campaignId has no grid", () => {
    expect(() =>
      call({ videoId: "vid-3", now: utc(8, 60), campaignId: "ghost" }),
    ).toThrow();
  });

  it("throws when the campaign's grid has zero slots", () => {
    expect(() =>
      call({
        videoId: "vid-3",
        now: utc(8, 60),
        grids: [{ campaignId: "c1", slots: [] }],
      }),
    ).toThrow();
  });
});
