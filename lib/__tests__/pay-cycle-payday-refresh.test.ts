/**
 * refreshTodaysPaydayRosters — selects brands whose pay cycle pays TODAY (an
 * OPEN cycle with periodEnd on today's UTC day), dedupes them, and refreshes
 * each brand's roster, aggregating counts + per-brand errors.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const findManyMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { payCycle: { findMany: (a: unknown) => findManyMock(a) } },
}));

const syncBrandRosterMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-roster-sync", () => ({
  syncBrandRoster: (id: string) => syncBrandRosterMock(id),
}));

import { refreshTodaysPaydayRosters } from "@/lib/pay-cycle-payday-refresh";

const at = (y: number, m: number, d: number, h = 7) =>
  new Date(Date.UTC(y, m - 1, d, h));

beforeEach(() => {
  findManyMock.mockReset();
  syncBrandRosterMock.mockReset();
  syncBrandRosterMock.mockResolvedValue({
    synced: 0,
    accountsSynced: 2,
    creatorsAffected: 1,
    syncErrors: [],
    matchJobIds: [],
  });
});

describe("refreshTodaysPaydayRosters", () => {
  it("refreshes each UNIQUE brand paying today", async () => {
    findManyMock.mockResolvedValue([
      { brandId: "b1" },
      { brandId: "b2" },
      { brandId: "b1" },
    ]);

    const r = await refreshTodaysPaydayRosters(at(2026, 6, 20));

    expect(r.paydayCycles).toBe(3);
    expect(r.brandsRefreshed).toBe(2);
    expect(syncBrandRosterMock).toHaveBeenCalledTimes(2);
    expect(syncBrandRosterMock).toHaveBeenCalledWith("b1");
    expect(syncBrandRosterMock).toHaveBeenCalledWith("b2");
    expect(r.accountsSynced).toBe(4); // 2 brands × 2 accounts
  });

  it("queries OPEN cycles bounded to today's UTC day", async () => {
    findManyMock.mockResolvedValue([]);

    await refreshTodaysPaydayRosters(at(2026, 6, 20));

    const where = findManyMock.mock.calls[0][0].where as {
      status: string;
      periodEnd: { gte: Date; lt: Date };
    };
    expect(where.status).toBe("OPEN");
    expect(where.periodEnd.gte).toEqual(new Date(Date.UTC(2026, 5, 20)));
    expect(where.periodEnd.lt).toEqual(new Date(Date.UTC(2026, 5, 21)));
  });

  it("ignores null / empty brandIds", async () => {
    findManyMock.mockResolvedValue([
      { brandId: "b1" },
      { brandId: null },
      { brandId: "" },
    ]);

    const r = await refreshTodaysPaydayRosters(at(2026, 6, 20));

    expect(r.brandsRefreshed).toBe(1);
    expect(syncBrandRosterMock).toHaveBeenCalledTimes(1);
  });

  it("collects per-brand errors and keeps going when one brand throws", async () => {
    findManyMock.mockResolvedValue([{ brandId: "b1" }, { brandId: "b2" }]);
    syncBrandRosterMock.mockImplementation((id: string) =>
      id === "b1"
        ? Promise.reject(new Error("boom"))
        : Promise.resolve({
            synced: 0,
            accountsSynced: 1,
            creatorsAffected: 0,
            syncErrors: ["acct: oops"],
          }),
    );

    const r = await refreshTodaysPaydayRosters(at(2026, 6, 20));

    expect(r.brandsRefreshed).toBe(2);
    expect(r.errors).toContain("b1: boom");
    expect(r.errors).toContain("b2: acct: oops");
    expect(r.accountsSynced).toBe(1); // only b2 succeeded
  });
});
