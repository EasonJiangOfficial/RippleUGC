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
  const existing = [...(opts.existing ?? [])];
  for (let i = 0; i < opts.count; i++) {
    const t = getNextScheduleTimeForVA({
      timezone: opts.timezone ?? TZ,
      workingHours: opts.workingHours ?? HOURS,
      dailyVideos: opts.dailyVideos,
      now: opts.now,
      existingScheduledTimes: existing,
    });
    expect(t).not.toBeNull();
    out.push(t!);
    existing.push(t!);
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
      existingScheduledTimes: [],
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
      existingScheduledTimes: [],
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
      existingScheduledTimes: [],
    });
    expect(next!.toISOString()).toBe("2026-06-15T16:00:00.000Z");
  });
});

describe("getNextScheduleTimeForVA — conflicts (one VA × 3 creators)", () => {
  const monday = new Date("2026-06-15T14:00:00.000Z");

  it("avoids minute-level conflicts across VA-managed creators", () => {
    const occupied = [
      new Date("2026-06-15T16:00:00.000Z"), // 09:00 PDT
      new Date("2026-06-15T18:40:00.000Z"), // 11:40 PDT
      new Date("2026-06-15T21:20:00.000Z"), // 14:20 PDT
    ];
    const next = getNextScheduleTimeForVA({
      timezone: TZ,
      workingHours: HOURS,
      dailyVideos: 4,
      now: monday,
      existingScheduledTimes: occupied,
    });
    expect(next!.toISOString()).toBe("2026-06-16T00:00:00.000Z");
  });

  it("rolls to the next working day when today's cap is full", () => {
    const occupied = [
      new Date("2026-06-15T16:00:00.000Z"),
      new Date("2026-06-15T20:00:00.000Z"),
      new Date("2026-06-16T00:00:00.000Z"),
    ];
    const next = getNextScheduleTimeForVA({
      timezone: TZ,
      workingHours: HOURS,
      dailyVideos: 3,
      now: monday,
      existingScheduledTimes: occupied,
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
