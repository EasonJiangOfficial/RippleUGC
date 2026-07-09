import { describe, it, expect } from "vitest";
import {
  buildVaSlotTimes,
  getNextScheduleTimeForVA,
  slotKey,
  zonedWallTimeToUtc,
} from "@/lib/drive/schedule-time";
import { DEFAULT_VA_WORKING_HOURS } from "@/lib/drive/va-working-hours";

const TZ = "America/Los_Angeles";
const HOURS = DEFAULT_VA_WORKING_HOURS;

const minuteKey = (d: Date): number => slotKey(d);

function scheduleVaBatch(opts: {
  dailyVideos: number;
  now: Date;
  count: number;
  existing?: Date[];
  workingHours?: typeof HOURS;
  timezone?: string;
}): Date[] {
  const out: Date[] = [];
  // Single-campaign batch: each placed post is BOTH a VA-global and a
  // this-campaign reservation, so the two sets stay identical here.
  const campaignOccupied = [...(opts.existing ?? [])];
  const vaGlobalScheduled = [...(opts.existing ?? [])];
  for (let i = 0; i < opts.count; i++) {
    const t = getNextScheduleTimeForVA({
      timezone: opts.timezone ?? TZ,
      workingHours: opts.workingHours ?? HOURS,
      dailyVideos: opts.dailyVideos,
      now: opts.now,
      vaGlobalScheduled,
      campaignOccupied,
    });
    expect(t).not.toBeNull();
    out.push(t!);
    campaignOccupied.push(t!);
    vaGlobalScheduled.push(t!);
  }
  return out;
}

describe("buildVaSlotTimes", () => {
  it("evenly spaces four slots across 09:00–17:00", () => {
    expect(buildVaSlotTimes(4, HOURS)).toEqual([
      { hour: 9, minute: 0 },
      { hour: 11, minute: 40 },
      { hour: 14, minute: 20 },
      { hour: 17, minute: 0 },
    ]);
  });

  it("returns only the start slot when dailyVideos is 1", () => {
    expect(buildVaSlotTimes(1, HOURS)).toEqual([{ hour: 9, minute: 0 }]);
  });
});

describe("getNextScheduleTimeForVA — even spacing", () => {
  const mondayMorning = new Date("2026-06-15T14:00:00.000Z");

  it("fills 09:00 → 13:00 → 17:00 then rolls to Tuesday", () => {
    const times = scheduleVaBatch({
      dailyVideos: 3,
      now: mondayMorning,
      count: 4,
    });
    expect(times.map((t) => t.toISOString())).toEqual([
      "2026-06-15T16:00:00.000Z",
      "2026-06-15T20:00:00.000Z",
      "2026-06-16T00:00:00.000Z",
      "2026-06-16T16:00:00.000Z",
    ]);
  });

  it("skips past slots and respects the 5-minute publish buffer", () => {
    // 14:16 PDT — 09:00/11:40/14:20 are past or inside the buffer; 17:00 wins
    const now = new Date("2026-06-15T21:16:00.000Z");
    const next = getNextScheduleTimeForVA({
      timezone: TZ,
      workingHours: HOURS,
      dailyVideos: 4,
      now,
      vaGlobalScheduled: [],
      campaignOccupied: [],
    });
    expect(next!.toISOString()).toBe("2026-06-16T00:00:00.000Z");
  });
});

describe("getNextScheduleTimeForVA — DST", () => {
  const jun = { year: 2026, month: 6, day: 15 };
  const jan = { year: 2026, month: 1, day: 15 };

  it("maps 09:00 Pacific wall time to UTC differently in PDT vs PST", () => {
    expect(zonedWallTimeToUtc(jun, 9, 0, TZ).getUTCHours()).toBe(16);
    expect(zonedWallTimeToUtc(jan, 9, 0, TZ).getUTCHours()).toBe(17);
  });

  it("schedules the first open slot on a winter Wednesday", () => {
    const now = new Date("2026-01-14T18:00:00.000Z");
    const next = getNextScheduleTimeForVA({
      timezone: TZ,
      workingHours: HOURS,
      dailyVideos: 3,
      now,
      vaGlobalScheduled: [],
      campaignOccupied: [],
    });
    expect(next!.getUTCHours()).toBe(21);
    expect(next!.getUTCMinutes()).toBe(0);
  });
});

describe("getNextScheduleTimeForVA — working days", () => {
  it("skips Saturday and Sunday", () => {
    const saturday = new Date("2026-06-13T15:00:00.000Z");
    const next = getNextScheduleTimeForVA({
      timezone: TZ,
      workingHours: HOURS,
      dailyVideos: 2,
      now: saturday,
      vaGlobalScheduled: [],
      campaignOccupied: [],
    });
    expect(next!.toISOString()).toBe("2026-06-15T16:00:00.000Z");
  });
});

describe("getNextScheduleTimeForVA — conflicts (one VA × 3 creators)", () => {
  const monday = new Date("2026-06-15T14:00:00.000Z");

  it("avoids minute-level conflicts across VA-managed creators", () => {
    // These belong to OTHER creators on the same VA — VA-global, NOT this
    // campaign. They must NOT count toward this campaign's cap, only block the
    // minute (VA-wide double-book guard).
    const otherCreators = [
      new Date("2026-06-15T16:00:00.000Z"), // 09:00 PDT
      new Date("2026-06-15T18:40:00.000Z"), // 11:40 PDT
      new Date("2026-06-15T21:20:00.000Z"), // 14:20 PDT
    ];
    const next = getNextScheduleTimeForVA({
      timezone: TZ,
      workingHours: HOURS,
      dailyVideos: 4,
      now: monday,
      vaGlobalScheduled: otherCreators,
      campaignOccupied: [], // this campaign has placed nothing today
    });
    expect(next!.toISOString()).toBe("2026-06-16T00:00:00.000Z"); // 17:00 PDT
  });

  it("rolls to the next working day when THIS campaign's cap is full", () => {
    // These are THIS campaign's own posts — they fill the per-campaign cap.
    const ownPosts = [
      new Date("2026-06-15T16:00:00.000Z"),
      new Date("2026-06-15T20:00:00.000Z"),
      new Date("2026-06-16T00:00:00.000Z"),
    ];
    const next = getNextScheduleTimeForVA({
      timezone: TZ,
      workingHours: HOURS,
      dailyVideos: 3,
      now: monday,
      vaGlobalScheduled: ownPosts,
      campaignOccupied: ownPosts,
    });
    expect(next!.toISOString()).toBe("2026-06-16T16:00:00.000Z");
  });

  it("schedules a batch for three creators without double-booking", () => {
    const times = scheduleVaBatch({ dailyVideos: 3, now: monday, count: 3 });
    const keys = new Set(times.map(minuteKey));
    expect(keys.size).toBe(3);
    expect(times[0].toISOString()).toBe("2026-06-15T16:00:00.000Z");
    expect(times[1].toISOString()).toBe("2026-06-15T20:00:00.000Z");
    expect(times[2].toISOString()).toBe("2026-06-16T00:00:00.000Z");
  });
});

// ─── Inc 5b: campaignOccupied (per-campaign cap) vs vaGlobalScheduled (VA-wide
// double-book) MUST stay split. A busy VA (many OTHER-campaign posts) must not
// starve a campaign that still has quota. ──────────────────────────────────────
describe("getNextScheduleTimeForVA — Inc 5b cap-starvation split", () => {
  const monday = new Date("2026-06-15T14:00:00.000Z");

  it("a busy VA roster does not consume THIS campaign's daily cap", () => {
    // The VA is busy with another creator's posts on two of this campaign's slot
    // minutes, but this campaign has placed nothing. The per-campaign cap (which
    // counts ONLY campaignOccupied = 0) is untouched, so the campaign still gets
    // a same-day slot (14:20 PDT) instead of being pushed to tomorrow.
    const otherCampaign = [
      new Date("2026-06-15T16:00:00.000Z"), // 09:00 PDT — other creator
      new Date("2026-06-15T18:40:00.000Z"), // 11:40 PDT — other creator
    ];
    const next = getNextScheduleTimeForVA({
      timezone: TZ,
      workingHours: HOURS,
      dailyVideos: 4,
      now: monday,
      vaGlobalScheduled: otherCampaign,
      campaignOccupied: [],
    });
    // 14:20 PDT = 21:20 UTC — same day, not rolled to tomorrow.
    expect(next!.toISOString()).toBe("2026-06-15T21:20:00.000Z");
  });

  it("cap is driven by campaignOccupied only — a full campaign rolls, even if VA-global is emptier than the campaign set", () => {
    // dailyVideos 2 → slots 09:00 & 17:00 PDT. The campaign has already placed
    // BOTH of its own posts (cap full), so the next one rolls to tomorrow — and
    // the VA-global set, even if it lists only ONE of them, does not override
    // the per-campaign cap decision.
    const ownBoth = [
      new Date("2026-06-15T16:00:00.000Z"), // 09:00 PDT
      new Date("2026-06-16T00:00:00.000Z"), // 17:00 PDT
    ];
    const next = getNextScheduleTimeForVA({
      timezone: TZ,
      workingHours: HOURS,
      dailyVideos: 2,
      now: monday,
      vaGlobalScheduled: ownBoth,
      campaignOccupied: ownBoth,
    });
    // Tomorrow 09:00 PDT = 16:00 UTC.
    expect(next!.toISOString()).toBe("2026-06-16T16:00:00.000Z");
  });
});
