import { describe, it, expect, vi, beforeEach } from "vitest";

const FIXED_DAY = 20272;

const mockPrisma = vi.hoisted(() => ({
  warmupTask: { count: vi.fn(), findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/va/warmup-queue", () => ({
  warmupDayIndex: (d?: Date) => (d ? 20200 : FIXED_DAY),
}));

import { getVaSelfPerformance } from "@/lib/va/analytics";

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.warmupTask.count.mockResolvedValue(5);
  mockPrisma.warmupTask.findMany.mockResolvedValue([
    { status: "DONE" },
    { status: "PENDING" },
    { status: "QA_PASSED" },
  ]);
});

describe("getVaSelfPerformance", () => {
  it("short-circuits on empty creatorIds", async () => {
    const out = await getVaSelfPerformance("va1", []);
    expect(out).toEqual({
      warmupCompleted: 0,
      warmupTodayTotal: 0,
      warmupTodayDone: 0,
      assignedCreators: 0,
    });
    expect(mockPrisma.warmupTask.count).not.toHaveBeenCalled();
  });

  it("counts completed warmups scoped to va + assigned creators", async () => {
    await getVaSelfPerformance("va1", ["cA", "cB"], { since: new Date("2026-06-01") });

    expect(mockPrisma.warmupTask.count).toHaveBeenCalledWith({
      where: expect.objectContaining({
        vaUserId: "va1",
        creatorUserId: { in: ["cA", "cB"] },
        status: { in: ["DONE", "QA_PASSED"] },
        day: { gte: 20200 },
      }),
    });
  });

  it("reports today totals from tasks on the current day", async () => {
    const out = await getVaSelfPerformance("va1", ["cA"]);
    expect(out.warmupTodayTotal).toBe(3);
    expect(out.warmupTodayDone).toBe(2);
    expect(out.assignedCreators).toBe(1);
    expect(mockPrisma.warmupTask.findMany).toHaveBeenCalledWith({
      where: {
        vaUserId: "va1",
        day: FIXED_DAY,
        creatorUserId: { in: ["cA"] },
      },
      select: { status: true },
    });
  });
});
