import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  warmupTask: { count: vi.fn(), findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

vi.mock("@/lib/va/warmup-queue", () => ({ warmupDayIndex: () => 20272 }));

import { getVaSelfPerformance } from "@/lib/va/analytics";

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.warmupTask.count.mockResolvedValue(4);
  mockPrisma.warmupTask.findMany.mockResolvedValue([
    { status: "DONE" },
    { status: "PENDING" },
  ]);
});

describe("getVaSelfPerformance", () => {
  it("short-circuits on empty assignment (no DB read)", async () => {
    const out = await getVaSelfPerformance("va1", []);
    expect(out).toEqual({
      warmupCompleted: 0,
      warmupTodayTotal: 0,
      warmupTodayDone: 0,
      assignedCreators: 0,
    });
    expect(mockPrisma.warmupTask.count).not.toHaveBeenCalled();
  });

  it("scopes warmup counts to the VA + assigned creators", async () => {
    await getVaSelfPerformance("va1", ["cA", "cB"]);
    expect(mockPrisma.warmupTask.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          vaUserId: "va1",
          creatorUserId: { in: ["cA", "cB"] },
        }),
      }),
    );
    expect(mockPrisma.warmupTask.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ day: 20272, creatorUserId: { in: ["cA", "cB"] } }),
      }),
    );
  });

  it("returns money-free shape only", async () => {
    const out = await getVaSelfPerformance("va1", ["cA"]);
    expect(out.assignedCreators).toBe(1);
    expect(out.warmupTodayDone).toBe(1);
    expect(JSON.stringify(out).toLowerCase()).not.toMatch(/pay|earn|payout/);
  });
});
