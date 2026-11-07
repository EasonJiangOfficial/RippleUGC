import { beforeEach, describe, expect, it, vi } from "vitest";

const { findMany, updateMany, notify } = vi.hoisted(() => ({
  findMany: vi.fn(), updateMany: vi.fn(), notify: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: { weeklyGoal: { findMany, updateMany } } }));
vi.mock("@/lib/notification-service", () => ({ notifyWeeklyGoalMilestone: notify }));

import { runWeeklyGoalMilestonePings } from "../weekly-goal-milestone-pings";

const goal = {
  id: "goal-1", creatorId: "student-1", brandId: "org-1", title: "Post 3 videos",
  createdAt: new Date("2026-11-11T15:00:00Z"),
  weekStartDate: new Date("2026-11-09T00:00:00Z"),
  dueDate: new Date("2026-11-20T00:00:00Z"),
  startPingSentAt: null, halfwayPingSentAt: null, dayBeforePingSentAt: null,
};

beforeEach(() => {
  vi.resetAllMocks();
  findMany.mockResolvedValue([{ ...goal }]);
  updateMany.mockResolvedValue({ count: 1 });
  notify.mockResolvedValue({ ok: true });
});

describe("runWeeklyGoalMilestonePings", () => {
  it("queries only open assigned goals in enabled orgs with missing stamps, bounded to 200", async () => {
    findMany.mockResolvedValue([]);
    const now = goal.createdAt;
    expect(await runWeeklyGoalMilestonePings(now)).toEqual({ sent: 0 });
    expect(findMany).toHaveBeenCalledExactlyOnceWith({
      where: {
        completedAt: null,
        brandId: { not: null },
        brand: { todosAndWeeklyGoalsEnabled: { not: false } },
        dueDate: { gte: new Date(now.getTime() - 86_400_000) },
        OR: [{ startPingSentAt: null }, { halfwayPingSentAt: null }, { dayBeforePingSentAt: null }],
      },
      select: {
        id: true, creatorId: true, brandId: true, title: true,
        createdAt: true, weekStartDate: true, dueDate: true,
        startPingSentAt: true, halfwayPingSentAt: true, dayBeforePingSentAt: true,
      },
      take: 200,
      orderBy: { dueDate: "asc" },
    });
    expect(updateMany).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("claims then sends start on the first sweep, scoped to the assigning org", async () => {
    const now = new Date("2026-11-11T15:04:00Z");
    expect(await runWeeklyGoalMilestonePings(now)).toEqual({ sent: 1 });
    expect(updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: goal.id, completedAt: null, startPingSentAt: null },
      data: { startPingSentAt: now },
    });
    expect(notify).toHaveBeenCalledExactlyOnceWith({
      userId: goal.creatorId, goalId: goal.id, milestone: "start",
      title: goal.title, dueDate: goal.dueDate, orgId: goal.brandId,
    });
    expect(updateMany.mock.invocationCallOrder[0]).toBeLessThan(notify.mock.invocationCallOrder[0]);
  });

  it("sends the three milestones once across repeated sweeps", async () => {
    const stored = { ...goal };
    findMany.mockImplementation(async () => [{ ...stored }]);
    updateMany.mockImplementation(async ({ data }) => {
      Object.assign(stored, data);
      return { count: 1 };
    });
    for (const now of [goal.createdAt, new Date("2026-11-16T07:30:00Z"), new Date("2026-11-19T14:00:00Z")]) {
      expect(await runWeeklyGoalMilestonePings(now)).toEqual({ sent: 1 });
      expect(await runWeeklyGoalMilestonePings(now)).toEqual({ sent: 0 });
    }
    expect(notify.mock.calls.map(([input]) => input.milestone)).toEqual(["start", "halfway", "day-before"]);
  });

  it("claims all three stamps but sends only start for a late-created goal", async () => {
    const now = new Date("2026-11-19T16:00:00Z");
    findMany.mockResolvedValue([{ ...goal, createdAt: now }]);
    await runWeeklyGoalMilestonePings(now);
    expect(updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: goal.id, completedAt: null, startPingSentAt: null, halfwayPingSentAt: null, dayBeforePingSentAt: null },
      data: { startPingSentAt: now, halfwayPingSentAt: now, dayBeforePingSentAt: now },
    });
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ milestone: "start" }));
  });

  it("on deploy catches up halfway alone and stamps both elapsed milestones", async () => {
    const now = new Date("2026-11-16T08:00:00Z");
    await runWeeklyGoalMilestonePings(now);
    expect(updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: goal.id, completedAt: null, startPingSentAt: null, halfwayPingSentAt: null },
      data: { startPingSentAt: now, halfwayPingSentAt: now },
    });
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ milestone: "halfway" }));
  });

  it("sends nothing at or after dueEnd", async () => {
    for (const now of [new Date("2026-11-21T00:00:00Z"), new Date("2026-11-21T00:01:00Z")]) {
      expect(await runWeeklyGoalMilestonePings(now)).toEqual({ sent: 0 });
    }
    expect(notify).not.toHaveBeenCalled();
  });

  it("does no write or send before the goal starts", async () => {
    await runWeeklyGoalMilestonePings(new Date("2026-11-11T14:59:00Z"));
    expect(updateMany).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("loses the claim if the goal was completed between read and write", async () => {
    updateMany.mockResolvedValue({ count: 0 });
    expect(await runWeeklyGoalMilestonePings(goal.createdAt)).toEqual({ sent: 0 });
    expect(updateMany.mock.calls[0][0].where.completedAt).toBeNull();
    expect(notify).not.toHaveBeenCalled();
  });

  it("two concurrent sweeps send each milestone once via compare-and-set", async () => {
    const stored: Record<string, unknown> = { ...goal };
    findMany.mockImplementation(async () => [{ ...stored }]);
    updateMany.mockImplementation(async ({ where, data }) => {
      const matches = Object.entries(where).every(([key, value]) => stored[key] === value);
      if (!matches) return { count: 0 };
      Object.assign(stored, data);
      return { count: 1 };
    });
    for (const now of [goal.createdAt, new Date("2026-11-16T07:30:00Z"), new Date("2026-11-19T14:00:00Z")]) {
      stored.completedAt = null;
      const results = await Promise.all([runWeeklyGoalMilestonePings(now), runWeeklyGoalMilestonePings(now)]);
      expect(results.map(result => result.sent).sort()).toEqual([0, 1]);
    }
    expect(notify.mock.calls.map(([input]) => input.milestone)).toEqual(["start", "halfway", "day-before"]);
  });

  it.each(["notify", "claim"])("a throw in one goal's %s does not stop the next goal", async (failure) => {
    findMany.mockResolvedValue([{ ...goal }, { ...goal, id: "goal-2" }]);
    const error = new Error("temporary failure");
    if (failure === "notify") notify.mockRejectedValueOnce(error);
    else updateMany.mockRejectedValueOnce(error);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await runWeeklyGoalMilestonePings(goal.createdAt)).toEqual({ sent: 1 });
      expect(notify).toHaveBeenLastCalledWith(expect.objectContaining({ goalId: "goal-2" }));
      expect(log).toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it("does not count failed inbox writes as sent", async () => {
    notify.mockResolvedValue({ ok: false, error: "DB write failed" });
    expect(await runWeeklyGoalMilestonePings(goal.createdAt)).toEqual({ sent: 0 });
  });
});
