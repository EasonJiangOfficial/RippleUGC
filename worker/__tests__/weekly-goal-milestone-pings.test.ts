import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { findMany, findMemberships, updateMany, notify } = vi.hoisted(() => ({
  findMany: vi.fn(), findMemberships: vi.fn(), updateMany: vi.fn(), notify: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: {
  weeklyGoal: { findMany, updateMany },
  brandMembership: { findMany: findMemberships },
} }));
vi.mock("@/lib/notification-service", () => ({ notifyWeeklyGoalMilestone: notify }));

import { runWeeklyGoalMilestonePings } from "../weekly-goal-milestone-pings";

const goal = {
  id: "goal-1", creatorId: "student-1", brandId: "org-1", title: "Post 3 videos",
  brand: { brandName: "Acme", name: "Acme account" },
  createdAt: new Date("2026-11-11T15:00:00Z"),
  weekStartDate: new Date("2026-11-09T00:00:00Z"),
  dueDate: new Date("2026-11-20T00:00:00Z"),
  startPingSentAt: null, halfwayPingSentAt: null, dayBeforePingSentAt: null,
};

beforeEach(() => {
  vi.resetAllMocks();
  findMany.mockResolvedValue([{ ...goal }]);
  findMemberships.mockResolvedValue([{ brandId: goal.brandId, creatorId: goal.creatorId }]);
  updateMany.mockResolvedValue({ count: 1 });
  notify.mockResolvedValue({ ok: true });
});

describe("runWeeklyGoalMilestonePings", () => {
  it("queries only open assigned goals in enabled orgs with missing stamps, bounded to 1000", async () => {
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
        brand: { select: { brandName: true, name: true } },
        createdAt: true, weekStartDate: true, dueDate: true,
        startPingSentAt: true, halfwayPingSentAt: true, dayBeforePingSentAt: true,
      },
      take: 1000,
      orderBy: { dueDate: "asc" },
    });
    expect(updateMany).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("claims then sends start on the first sweep, scoped to the assigning org", async () => {
    const now = new Date("2026-11-11T15:04:00Z");
    expect(await runWeeklyGoalMilestonePings(now)).toEqual({ sent: 1 });
    expect(updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: goal.id, completedAt: null, weekStartDate: goal.weekStartDate, dueDate: goal.dueDate, startPingSentAt: null },
      data: { startPingSentAt: now },
    });
    expect(notify).toHaveBeenCalledExactlyOnceWith({
      userId: goal.creatorId, goalId: goal.id, milestone: "start",
      title: goal.title, dueDate: goal.dueDate, orgId: goal.brandId,
      orgName: "Acme",
    });
    expect(findMemberships).toHaveBeenCalledExactlyOnceWith({
      where: { brandId: { in: [goal.brandId] }, creatorId: { in: [goal.creatorId] } },
      select: { brandId: true, creatorId: true },
    });
    expect(findMany.mock.invocationCallOrder[0]).toBeLessThan(findMemberships.mock.invocationCallOrder[0]);
    expect(findMemberships.mock.invocationCallOrder[0]).toBeLessThan(updateMany.mock.invocationCallOrder[0]);
    expect(updateMany.mock.invocationCallOrder[0]).toBeLessThan(notify.mock.invocationCallOrder[0]);
  });

  it("leaves every stamp null and sends nothing when the student has left the org", async () => {
    const stored = { ...goal };
    findMany.mockResolvedValue([stored]);
    findMemberships.mockResolvedValue([]);
    expect(await runWeeklyGoalMilestonePings(goal.createdAt)).toEqual({ sent: 0 });
    expect(updateMany).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(stored).toMatchObject({
      startPingSentAt: null, halfwayPingSentAt: null, dayBeforePingSentAt: null,
    });
  });

  it("matches exact membership pairs rather than the brand and creator sets independently", async () => {
    findMany.mockResolvedValue([
      { ...goal },
      { ...goal, id: "goal-2", brandId: "org-2", creatorId: "student-2" },
    ]);
    findMemberships.mockResolvedValue([
      { brandId: "org-1", creatorId: "student-2" },
      { brandId: "org-2", creatorId: "student-1" },
    ]);
    expect(await runWeeklyGoalMilestonePings(goal.createdAt)).toEqual({ sent: 0 });
    expect(findMemberships).toHaveBeenCalledExactlyOnceWith({
      where: {
        brandId: { in: ["org-1", "org-2"] },
        creatorId: { in: ["student-1", "student-2"] },
      },
      select: { brandId: true, creatorId: true },
    });
    expect(updateMany).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it.each([
    [{ brandName: "Acme", name: "Acme account" }, "Acme"],
    [{ brandName: null, name: "User Generated Motion" }, "User Generated Motion"],
    [{ brandName: null, name: null }, "your team"],
  ])("passes the org display name with brandName then name then team fallback: %s", async (brand, orgName) => {
    findMany.mockResolvedValue([{ ...goal, brand }]);
    expect(await runWeeklyGoalMilestonePings(goal.createdAt)).toEqual({ sent: 1 });
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ orgName }));
  });

  it("reads only the injected cap, while the default 1000-row page reaches a due third goal", async () => {
    const futureStart = new Date("2026-11-12T00:00:00Z");
    const liveGoals = [
      { ...goal, id: "future-1", weekStartDate: futureStart, dueDate: new Date("2026-11-18T00:00:00Z") },
      { ...goal, id: "future-2", weekStartDate: futureStart, dueDate: new Date("2026-11-19T00:00:00Z") },
      { ...goal, id: "due-third" },
    ];
    const pages: typeof liveGoals[] = [];
    findMany.mockImplementation(async ({ take }) => {
      const page = liveGoals.slice(0, take);
      pages.push(page);
      return page;
    });

    expect(await runWeeklyGoalMilestonePings(goal.createdAt, { cap: 2 })).toEqual({ sent: 0 });
    expect(findMany).toHaveBeenNthCalledWith(1, expect.objectContaining({ take: 2, orderBy: { dueDate: "asc" } }));
    expect(pages[0].map(row => row.id)).toEqual(["future-1", "future-2"]);
    expect(updateMany).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();

    expect(await runWeeklyGoalMilestonePings(goal.createdAt)).toEqual({ sent: 1 });
    expect(findMany).toHaveBeenNthCalledWith(2, expect.objectContaining({ take: 1000, orderBy: { dueDate: "asc" } }));
    expect(pages[1].map(row => row.id)).toEqual(["future-1", "future-2", "due-third"]);
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ goalId: "due-third", milestone: "start" }));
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
      where: { id: goal.id, completedAt: null, weekStartDate: goal.weekStartDate, dueDate: goal.dueDate, startPingSentAt: null, halfwayPingSentAt: null, dayBeforePingSentAt: null },
      data: { startPingSentAt: now, halfwayPingSentAt: now, dayBeforePingSentAt: now },
    });
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ milestone: "start" }));
  });

  it("on deploy sends the unsent start alone and stamps both elapsed milestones", async () => {
    const now = new Date("2026-11-16T08:00:00Z");
    await runWeeklyGoalMilestonePings(now);
    expect(updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: goal.id, completedAt: null, weekStartDate: goal.weekStartDate, dueDate: goal.dueDate, startPingSentAt: null, halfwayPingSentAt: null },
      data: { startPingSentAt: now, halfwayPingSentAt: now },
    });
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ milestone: "start" }));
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

  it("loses the claim if the goal's dates moved between read and write", async () => {
    const stored: Record<string, unknown> = { ...goal };
    findMany.mockImplementation(async () => {
      const read = { ...stored };
      // A leader moves the goal to the next week right after the sweep's read.
      stored.weekStartDate = new Date("2026-11-16T00:00:00Z");
      stored.dueDate = new Date("2026-11-27T00:00:00Z");
      return [read];
    });
    updateMany.mockImplementation(async ({ where }) => {
      const matches = Object.entries(where).every(([key, value]) =>
        value instanceof Date ? (stored[key] as Date).getTime() === value.getTime() : stored[key] === value);
      return { count: matches ? 1 : 0 };
    });
    expect(await runWeeklyGoalMilestonePings(new Date("2026-11-16T07:30:00Z"))).toEqual({ sent: 0 });
    expect(updateMany.mock.calls[0][0].where).toMatchObject({
      weekStartDate: goal.weekStartDate, dueDate: goal.dueDate,
    });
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

describe("weekly-goal milestone cron logging", () => {
  // Execute the actual lock callback without importing the worker's startup side effects.
  const source = ts.createSourceFile("worker/index.ts", readFileSync("worker/index.ts", "utf8"), ts.ScriptTarget.Latest, true);
  let callback: ts.Node | undefined;
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && node.expression.getText(source) === "safeWithCronLock"
      && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === "weekly-goal-milestone-pings") {
      callback = node.arguments[2];
    }
    ts.forEachChild(node, visit);
  }
  visit(source);

  it.each([0, 1])("logs only positive send counts (sent=%i)", async (sent) => {
    expect(callback).toBeDefined();
    const log = vi.fn();
    const sweep = vi.fn().mockResolvedValue({ sent });
    const run = runInNewContext(`(${callback!.getText(source)})`, {
      runWeeklyGoalMilestonePings: sweep,
      console: { log },
    });
    await run();
    expect(sweep).toHaveBeenCalledExactlyOnceWith();
    if (sent === 0) expect(log).not.toHaveBeenCalled();
    else expect(log).toHaveBeenCalledExactlyOnceWith("[cron] weekly-goal milestones: 1 sent");
  });
});
