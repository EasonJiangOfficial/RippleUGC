/**
 * lib/ultra/__tests__/script-drop-deficit.test.ts — Inc 5b deficit exclusion.
 *
 * The daily script-drop measures its deficit as `dailyVideos − droppedToday`.
 * A row that was dropped inside TODAY's UTC window but has since been marked
 * LATE (its VA-tz film day ended before footage arrived) must NOT be counted in
 * droppedToday — otherwise yesterday's miss silently consumes today's quota.
 */
import { describe, it, expect } from "vitest";
import { droppedTodayCountWhere } from "@/lib/ultra/script-drop";

const WINDOW = {
  startUtc: new Date("2026-07-08T00:00:00.000Z"),
  endUtc: new Date("2026-07-09T00:00:00.000Z"),
};

interface Row {
  userId: string;
  campaignId: string;
  ultraScriptDroppedAt: Date | null;
  isLate: boolean;
}

/** Minimal matcher mirroring how Prisma would apply the where to a row. */
function matches(row: Row, where: ReturnType<typeof droppedTodayCountWhere>): boolean {
  if (row.userId !== where.userId) return false;
  if (row.campaignId !== where.campaignId) return false;
  if (row.ultraScriptDroppedAt == null) return false;
  const t = row.ultraScriptDroppedAt.getTime();
  if (!(t >= where.ultraScriptDroppedAt.gte.getTime())) return false;
  if (!(t < where.ultraScriptDroppedAt.lt.getTime())) return false;
  if (row.isLate !== where.isLate) return false;
  return true;
}

describe("droppedTodayCountWhere — LATE rows excluded from the deficit", () => {
  it("carries an explicit isLate: false filter", () => {
    const where = droppedTodayCountWhere("u1", "c1", WINDOW);
    expect(where.isLate).toBe(false);
  });

  it("counts a same-window non-LATE row but NOT a same-window LATE row", () => {
    const where = droppedTodayCountWhere("u1", "c1", WINDOW);
    // Both dropped inside today's UTC window; one is now LATE.
    const active: Row = {
      userId: "u1",
      campaignId: "c1",
      ultraScriptDroppedAt: new Date("2026-07-08T14:00:00.000Z"),
      isLate: false,
    };
    const lateSameWindow: Row = {
      userId: "u1",
      campaignId: "c1",
      // 02:00 UTC = prior-evening Pacific — its Pacific film day already ended,
      // so the sweep flipped isLate=true even though it sits in today's window.
      ultraScriptDroppedAt: new Date("2026-07-08T02:00:00.000Z"),
      isLate: true,
    };
    expect(matches(active, where)).toBe(true);
    // The load-bearing assertion: the LATE row does NOT consume today's quota.
    expect(matches(lateSameWindow, where)).toBe(false);
  });

  it("scopes to the given user + campaign + window", () => {
    const where = droppedTodayCountWhere("u1", "c1", WINDOW);
    const otherCampaign: Row = {
      userId: "u1",
      campaignId: "c2",
      ultraScriptDroppedAt: new Date("2026-07-08T14:00:00.000Z"),
      isLate: false,
    };
    const yesterday: Row = {
      userId: "u1",
      campaignId: "c1",
      ultraScriptDroppedAt: new Date("2026-07-07T14:00:00.000Z"),
      isLate: false,
    };
    expect(matches(otherCampaign, where)).toBe(false);
    expect(matches(yesterday, where)).toBe(false);
  });
});
