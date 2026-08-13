/**
 * Tests for lib/planner/add-row-slot.ts — where an explicit "Add row" click
 * puts the new planner row.
 *
 * Everything here is expressed in LOCAL time on purpose (the module builds
 * timestamps in the browser's timezone, the same way the daily-row generator
 * does), so the assertions read `.hour` / `.date` and round-trip the ISO back
 * through `Date` rather than hard-coding a UTC literal that would only hold
 * in one timezone.
 */
import { describe, it, expect } from "vitest";
import {
  ADD_ROW_FIRST_HOUR,
  ADD_ROW_LAST_HOUR,
  ADD_ROW_MAX_DAY_LOOKAHEAD,
  addRowScheduledAt,
  localHourKey,
  nextAddRowSlot,
  seedCampaignIdForAddRow,
} from "@/lib/planner/add-row-slot";

const TODAY = "2026-08-09";

/** Every local hour of `date` that the creative window covers. */
function fullDay(date: string): string[] {
  const out: string[] = [];
  for (let h = ADD_ROW_FIRST_HOUR; h <= ADD_ROW_LAST_HOUR; h++) {
    out.push(addRowScheduledAt(date, h));
  }
  return out;
}

describe("addRowScheduledAt", () => {
  it("builds the timestamp in LOCAL time, on the requested day and hour", () => {
    for (let h = ADD_ROW_FIRST_HOUR; h <= ADD_ROW_LAST_HOUR; h++) {
      const d = new Date(addRowScheduledAt(TODAY, h));
      expect(d.getFullYear()).toBe(2026);
      expect(d.getMonth()).toBe(7); // August
      expect(d.getDate()).toBe(9);
      expect(d.getHours()).toBe(h);
      expect(d.getMinutes()).toBe(0);
    }
  });
});

describe("localHourKey", () => {
  it("buckets a timestamp by its LOCAL date and hour", () => {
    expect(localHourKey(addRowScheduledAt(TODAY, 13))).toBe("2026-08-09@13");
  });

  it("discards minutes — 09:30 occupies the 09:00 slot", () => {
    const at = new Date(2026, 7, 9, 9, 30, 0, 0);
    expect(localHourKey(at.toISOString())).toBe("2026-08-09@9");
  });

  it("returns null for an unparseable timestamp instead of throwing", () => {
    expect(localHourKey("not-a-date")).toBeNull();
    expect(localHourKey("")).toBeNull();
  });
});

describe("nextAddRowSlot — the empty day", () => {
  it("puts the first row of the day at 09:00 local, today", () => {
    const slot = nextAddRowSlot({ today: TODAY, scheduledAtIsos: [] });
    expect(slot.date).toBe(TODAY);
    expect(slot.hour).toBe(ADD_ROW_FIRST_HOUR);
    expect(slot.rolledToLaterDay).toBe(false);
    expect(slot.exhausted).toBe(false);
    expect(new Date(slot.scheduledAt).getHours()).toBe(ADD_ROW_FIRST_HOUR);
  });

  it("ignores unparseable existing timestamps rather than being blocked by them", () => {
    const slot = nextAddRowSlot({
      today: TODAY,
      scheduledAtIsos: ["", "garbage", "not-a-date"],
    });
    expect(slot.hour).toBe(ADD_ROW_FIRST_HOUR);
    expect(slot.date).toBe(TODAY);
  });
});

describe("nextAddRowSlot — does not double up with the daily rows", () => {
  it("a 3/day campaign's 09/13/17 rows push the new row to 10:00, not onto 09:00", () => {
    // Exactly what lib/posts/ensure-daily-rows.ts creates for dailyVideos = 3.
    const daily = [9, 13, 17].map((h) => addRowScheduledAt(TODAY, h));
    const slot = nextAddRowSlot({ today: TODAY, scheduledAtIsos: daily });

    expect(slot.date).toBe(TODAY);
    expect(slot.hour).toBe(10);
    expect(slot.rolledToLaterDay).toBe(false);
    // The whole point: it is NOT a second row stacked on an occupied hour.
    expect(daily).not.toContain(slot.scheduledAt);
  });

  it("repeated clicks keep advancing — three presses give three distinct hours", () => {
    const taken = [9, 13, 17].map((h) => addRowScheduledAt(TODAY, h));
    const picked: number[] = [];
    for (let i = 0; i < 3; i++) {
      const slot = nextAddRowSlot({ today: TODAY, scheduledAtIsos: taken });
      picked.push(slot.hour);
      taken.push(slot.scheduledAt); // the row the click just created
    }
    expect(picked).toEqual([10, 11, 12]);
    expect(new Set(picked).size).toBe(3);
  });

  it("counts rows from EVERY campaign and status, the way the daily fill does", () => {
    // A POSTED row still occupies its hour — ensureDailyRows counts any status
    // in the local-day window, and stacking on top of a shipped video is
    // exactly as confusing as stacking on top of a pending one.
    const slot = nextAddRowSlot({
      today: TODAY,
      scheduledAtIsos: [addRowScheduledAt(TODAY, 9)],
    });
    expect(slot.hour).toBe(10);
  });

  it("a row on ANOTHER day does not consume today's 09:00", () => {
    const slot = nextAddRowSlot({
      today: TODAY,
      scheduledAtIsos: [addRowScheduledAt("2026-08-10", 9)],
    });
    expect(slot.date).toBe(TODAY);
    expect(slot.hour).toBe(ADD_ROW_FIRST_HOUR);
  });
});

describe("nextAddRowSlot — today is full", () => {
  it("rolls to tomorrow 09:00 rather than refusing the click", () => {
    const slot = nextAddRowSlot({
      today: TODAY,
      scheduledAtIsos: fullDay(TODAY),
    });
    expect(slot.date).toBe("2026-08-10");
    expect(slot.hour).toBe(ADD_ROW_FIRST_HOUR);
    expect(slot.rolledToLaterDay).toBe(true);
    expect(slot.exhausted).toBe(false);
  });

  it("keeps rolling while consecutive days are full", () => {
    const slot = nextAddRowSlot({
      today: TODAY,
      scheduledAtIsos: [
        ...fullDay(TODAY),
        ...fullDay("2026-08-10"),
        ...fullDay("2026-08-11"),
      ],
    });
    expect(slot.date).toBe("2026-08-12");
    expect(slot.hour).toBe(ADD_ROW_FIRST_HOUR);
    expect(slot.rolledToLaterDay).toBe(true);
  });

  it("rolls across a month boundary", () => {
    const slot = nextAddRowSlot({
      today: "2026-08-31",
      scheduledAtIsos: fullDay("2026-08-31"),
    });
    expect(slot.date).toBe("2026-09-01");
  });

  it("past the lookahead it still returns a row (today 23:00), flagged exhausted", () => {
    const isos: string[] = [];
    for (let d = 0; d < ADD_ROW_MAX_DAY_LOOKAHEAD; d++) {
      const day = new Date(2026, 7, 9 + d);
      const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
      isos.push(...fullDay(key));
    }
    const slot = nextAddRowSlot({ today: TODAY, scheduledAtIsos: isos });
    expect(slot.exhausted).toBe(true);
    expect(slot.date).toBe(TODAY);
    expect(slot.hour).toBe(ADD_ROW_LAST_HOUR);
    // Still a real timestamp — the click is never dropped.
    expect(Number.isNaN(new Date(slot.scheduledAt).getTime())).toBe(false);
  });
});

describe("nextAddRowSlot — malformed today", () => {
  it("does not throw, and still produces a parseable timestamp", () => {
    const slot = nextAddRowSlot({ today: "garbage", scheduledAtIsos: [] });
    expect(Number.isNaN(new Date(slot.scheduledAt).getTime())).toBe(false);
  });
});

describe("seedCampaignIdForAddRow", () => {
  it("attaches the campaign when there is exactly one (nothing to choose)", () => {
    expect(seedCampaignIdForAddRow([{ id: "camp-1" }])).toBe("camp-1");
  });

  it("sends no campaign when there are several — the slideout asks", () => {
    expect(seedCampaignIdForAddRow([{ id: "camp-1" }, { id: "camp-2" }])).toBe("");
  });

  it("sends no campaign when the user has none", () => {
    expect(seedCampaignIdForAddRow([])).toBe("");
  });
});
