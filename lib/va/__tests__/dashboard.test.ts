import { describe, it, expect, vi, beforeEach } from "vitest";

const FIXED_DAY = 20272;

const mockPrisma = vi.hoisted(() => ({
  warmupTask: { findMany: vi.fn() },
  scheduledPost: { count: vi.fn() },
  user: { findMany: vi.fn() },
}));
const mockGetVaSelfPerformance = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/va/analytics", () => ({
  getVaSelfPerformance: (...args: unknown[]) =>
    mockGetVaSelfPerformance(...args),
}));
vi.mock("@/lib/va/warmup-queue", () => ({
  warmupDayIndex: (d?: Date) => (d ? 20200 : FIXED_DAY),
}));

import {
  getVaDashboard,
  groupWarmupCompletionsByDay,
} from "@/lib/va/dashboard";

beforeEach(() => {
  vi.clearAllMocks();
  mockGetVaSelfPerformance.mockResolvedValue({
    warmupCompleted: 4,
    warmupTodayTotal: 2,
    warmupTodayDone: 1,
    assignedCreators: 1,
  });
  mockPrisma.warmupTask.findMany.mockResolvedValue([]);
  mockPrisma.scheduledPost.count.mockResolvedValue(0);
  mockPrisma.user.findMany.mockResolvedValue([
    { id: "cA", name: "Alice", email: "alice@test.com" },
  ]);
});

describe("groupWarmupCompletionsByDay", () => {
  it("zero-seeds missing days and counts completions per UTC day", () => {
    const trend = groupWarmupCompletionsByDay(
      [
        { completedAt: new Date("2026-07-02T08:00:00.000Z") },
        { completedAt: new Date("2026-07-02T18:00:00.000Z") },
        { completedAt: null },
      ],
      ["2026-07-01", "2026-07-02"],
    );

    expect(trend).toEqual([
      { date: "2026-07-01", count: 0 },
      { date: "2026-07-02", count: 2 },
    ]);
  });
});

describe("getVaDashboard", () => {
  it("short-circuits when there are no assigned creators", async () => {
    const out = await getVaDashboard("va1", [], {
      since: new Date("2026-06-01"),
      period: "30d",
    });

    expect(out.byCreator).toEqual([]);
    expect(out.todayQueue).toEqual({ pending: 0, claimed: 0, total: 0 });
    expect(out.upcomingPosts).toBe(0);
    expect(mockPrisma.warmupTask.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.scheduledPost.count).not.toHaveBeenCalled();
  });

  it("scopes warmup queries to the acting VA and assigned creators", async () => {
    await getVaDashboard("va1", ["cA"], {
      since: new Date("2026-06-01"),
      period: "7d",
    });

    const trendCall = mockPrisma.warmupTask.findMany.mock.calls[0][0];
    expect(trendCall.where.vaUserId).toBe("va1");
    expect(trendCall.where.creatorUserId).toEqual({ in: ["cA"] });
    expect(trendCall.where.status).toEqual({ in: ["DONE", "QA_PASSED"] });

    expect(mockPrisma.scheduledPost.count).toHaveBeenCalledWith({
      where: expect.objectContaining({
        userId: { in: ["cA"] },
        status: { in: ["SCHEDULED", "PENDING_APPROVAL", "PUBLISHING"] },
      }),
    });
  });
});
