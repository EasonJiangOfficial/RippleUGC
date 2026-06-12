/**
 * Reproduction harness for Jordan's prod config (NOT committed):
 * slots 09:00/12:00/18:00 Australia/Melbourne, dailyVideos 3,
 * scheduleStartTime "10:00", now = 2026-06-11T03:00:00Z.
 * Old code emitted one post/day at 00:00 UTC (= 10:00 Melbourne start time).
 * The current allocator must fill the actual Melbourne slots, 3/day.
 */
import { describe, it, expect } from "vitest";
import { getNextScheduleTime, slotKey } from "@/lib/drive/schedule-time";

const CUSTOM = JSON.stringify(["09:00", "12:00", "18:00"]);
const TZ = "Australia/Melbourne"; // UTC+10 (no DST in June)
const NOW = new Date("2026-06-11T03:00:00.000Z"); // 1:00 PM Melbourne

describe("Jordan repro: Melbourne custom slots", () => {
  it("fills 18:00 Melbourne today first (09:00/12:00 already past)", () => {
    const t = getNextScheduleTime(CUSTOM, null, "10:00", NOW, 3, 0, TZ, NOW, new Set());
    expect(t?.toISOString()).toBe("2026-06-11T08:00:00.000Z"); // 18:00 Melb
  });

  it("a batch of 7 files fills 3/day on exact Melbourne slots", () => {
    const occupied = new Set<number>();
    const got: string[] = [];
    for (let i = 0; i < 7; i++) {
      const t = getNextScheduleTime(CUSTOM, null, "10:00", NOW, 3, 0, TZ, NOW, occupied);
      expect(t).not.toBeNull();
      occupied.add(slotKey(t!));
      got.push(t!.toISOString());
    }
    expect(got).toEqual([
      "2026-06-11T08:00:00.000Z", // Jun 11 18:00 Melb
      "2026-06-11T23:00:00.000Z", // Jun 12 09:00 Melb
      "2026-06-12T02:00:00.000Z", // Jun 12 12:00 Melb
      "2026-06-12T08:00:00.000Z", // Jun 12 18:00 Melb
      "2026-06-12T23:00:00.000Z", // Jun 13 09:00 Melb
      "2026-06-13T02:00:00.000Z", // Jun 13 12:00 Melb
      "2026-06-13T08:00:00.000Z", // Jun 13 18:00 Melb
    ]);
  });

  it("never returns the scheduleStartTime midnight-UTC pattern (the old bug)", () => {
    const occupied = new Set<number>();
    for (let i = 0; i < 9; i++) {
      const t = getNextScheduleTime(CUSTOM, null, "10:00", NOW, 3, 0, TZ, NOW, occupied);
      expect(t).not.toBeNull();
      // 00:00 UTC == 10:00 Melbourne == the folder's scheduleStartTime: the
      // old anchor bug emitted exactly this, one per day.
      expect(t!.toISOString()).not.toMatch(/T00:00:00/);
      occupied.add(slotKey(t!));
    }
  });

  it("existing wrong rows at 00:00 UTC do NOT block the real slots", () => {
    // Jordan's 12 broken rows sit at 00:00 UTC daily — off-slot times must
    // not consume slot capacity (only exact slot minutes count).
    const occupied = new Set<number>([
      slotKey(new Date("2026-06-12T00:00:00.000Z")),
      slotKey(new Date("2026-06-13T00:00:00.000Z")),
    ]);
    const t = getNextScheduleTime(CUSTOM, null, "10:00", NOW, 3, 0, TZ, NOW, occupied);
    expect(t?.toISOString()).toBe("2026-06-11T08:00:00.000Z");
  });
});
