import { describe, it, expect, vi, beforeEach } from "vitest";
const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    weeklyGoal: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
    brandMembership: { findMany: vi.fn() },
    user: { findMany: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
import {
  getWeeklyGoalsForCreator,
  getPersonalWeeklyGoalsForCreator,
  getAssignedWeeklyGoalsForLeader,
  getAssignedWeeklyGoalSummariesForMember,
  createWeeklyGoal,
  createAssignedWeeklyGoal,
  updateWeeklyGoal,
  updateAssignedWeeklyGoal,
  setWeeklyGoalCompletion,
  setWeeklyGoalCompletionForLeader,
  deleteWeeklyGoal,
  weekStartUtc,
  weekEndUtc,
} from "@/lib/community/weekly-goals";

const DAY = 86_400_000;
const NOW = new Date("2026-06-20T12:00:00.000Z");
const WEEK_START = weekStartUtc(NOW);
const WEEK_END = weekEndUtc(WEEK_START);
const ROW = { id: "g1", brandId: null, title: "Ship", description: null, weekStartDate: WEEK_START, dueDate: WEEK_END, completedAt: null };

beforeEach(() => vi.clearAllMocks());

describe("weekStartUtc / weekEndUtc", () => {
  it("anchors Monday→Sunday", () => {
    expect(WEEK_START.toISOString()).toBe("2026-06-15T00:00:00.000Z");
    expect(WEEK_END.toISOString()).toBe("2026-06-21T00:00:00.000Z");
  });
});

describe("getWeeklyGoalsForCreator", () => {
  it("sorts incomplete before done", async () => {
    prismaMock.weeklyGoal.findMany.mockResolvedValue([
      { ...ROW, id: "done1", completedAt: NOW },
      { ...ROW, id: "open" },
    ]);
    expect((await getWeeklyGoalsForCreator("m1", NOW)).map((g) => g.id)).toEqual(["open", "done1"]);
  });
});

describe("getPersonalWeeklyGoalsForCreator", () => {
  it("filters to brandId null", async () => {
    prismaMock.weeklyGoal.findMany.mockResolvedValue([ROW]);
    await getPersonalWeeklyGoalsForCreator("m1", NOW);
    expect(prismaMock.weeklyGoal.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { creatorId: "m1", brandId: null } }),
    );
  });
});

describe("createWeeklyGoal", () => {
  it("creates personal goal", async () => {
    prismaMock.weeklyGoal.create.mockResolvedValue(ROW);
    await createWeeklyGoal("m1", { title: "Ship" }, NOW);
    expect(prismaMock.weeklyGoal.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ brandId: null, creatorId: "m1" }) }),
    );
  });
});

describe("createAssignedWeeklyGoal", () => {
  it("creates org-scoped goal", async () => {
    prismaMock.weeklyGoal.findFirst.mockResolvedValue(null);
    prismaMock.weeklyGoal.create.mockResolvedValue({ ...ROW, brandId: "org1" });
    await createAssignedWeeklyGoal("org1", "m1", { title: "Post 5" }, NOW);
    expect(prismaMock.weeklyGoal.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: {
        brandId: "org1", creatorId: "m1", title: "Post 5", description: null,
        weekStartDate: WEEK_START, dueDate: WEEK_END, sortOrder: 0,
      } }),
    );
  });

  it("uses an explicit UTC deadline while keeping the current Monday start and sort order", async () => {
    prismaMock.weeklyGoal.findFirst.mockResolvedValue({ sortOrder: 2 });
    prismaMock.weeklyGoal.create.mockResolvedValue({ ...ROW, brandId: "org1" });
    await createAssignedWeeklyGoal("org1", "m1", { title: "Post 3 videos a day", dueDate: "2026-11-20" }, new Date("2026-11-11T15:00Z"));
    expect(prismaMock.weeklyGoal.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        weekStartDate: new Date("2026-11-09T00:00Z"),
        dueDate: new Date("2026-11-20T00:00Z"),
        sortOrder: 3,
      }),
    }));
  });

  it("honors an explicit week start with an explicit deadline", async () => {
    prismaMock.weeklyGoal.create.mockResolvedValue({ ...ROW, brandId: "org1" });
    await createAssignedWeeklyGoal("org1", "m1", {
      title: "Ship", weekStartDate: "2026-11-16", dueDate: "2026-11-20",
    }, NOW);
    expect(prismaMock.weeklyGoal.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ weekStartDate: new Date("2026-11-16T00:00Z"), dueDate: new Date("2026-11-20T00:00Z") }),
    }));
  });

  it("rejects a deadline before the week start before querying or writing", async () => {
    await expect(createAssignedWeeklyGoal("org1", "m1", {
      title: "Ship", dueDate: "2026-11-08",
    }, new Date("2026-11-11T15:00Z"))).rejects.toThrow(RangeError);
    expect(prismaMock.weeklyGoal.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.weeklyGoal.create).not.toHaveBeenCalled();
  });
});

describe("member summaries include goals spanning the current week", () => {
  beforeEach(() => {
    prismaMock.brandMembership.findMany.mockResolvedValue([{
      brandId: "org1",
      brand: { name: "Acme", brandName: null, orgType: "COMMUNITY", todosAndWeeklyGoalsEnabled: true, showMemberDashboardTodos: true },
    }]);
    // Emulate the database date predicates against real rows, so an equality
    // filter or a missing boundary makes the inclusion table fail.
    prismaMock.weeklyGoal.findMany.mockImplementation(async ({ where }) => {
      const rows = [
        { ...ROW, id: "last", brandId: "org1", weekStartDate: new Date("2026-11-02T00:00Z"), dueDate: new Date("2026-11-08T00:00Z") },
        { ...ROW, id: "this", brandId: "org1", weekStartDate: new Date("2026-11-09T00:00Z"), dueDate: new Date("2026-11-15T00:00Z") },
        { ...ROW, id: "next", brandId: "org1", weekStartDate: new Date("2026-11-16T00:00Z"), dueDate: new Date("2026-11-22T00:00Z") },
        { ...ROW, id: "multi", brandId: "org1", weekStartDate: new Date("2026-11-09T00:00Z"), dueDate: new Date("2026-11-20T00:00Z") },
      ];
      return rows.filter((row) => row.weekStartDate <= where.weekStartDate.lte && row.dueDate >= where.dueDate.gte);
    });
  });

  it.each([
    ["2026-11-02T15:00Z", ["last"]],
    ["2026-11-11T15:00Z", ["this"]],
    ["2026-11-16T15:00Z", ["next"]],
    ["2026-11-23T15:00Z", []],
  ])("keeps 7-day goals in their original weeks at %s", async (now, ids) => {
    const summaries = await getAssignedWeeklyGoalSummariesForMember("m1", new Date(now));
    expect(summaries.flatMap((s) => s.goals).filter((g) => g.id !== "multi").map((g) => g.id)).toEqual(ids);
  });

  it.each([
    ["2026-11-02T15:00Z", false],
    ["2026-11-11T15:00Z", true],
    ["2026-11-16T15:00Z", true],
    ["2026-11-23T15:00Z", false],
  ])("includes a multi-week goal only in the weeks it spans at %s", async (now, included) => {
    const date = new Date(now);
    const summaries = await getAssignedWeeklyGoalSummariesForMember("m1", date);
    expect(summaries.flatMap((s) => s.goals).some((g) => g.id === "multi")).toBe(included);
    expect(prismaMock.weeklyGoal.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { creatorId: "m1", brandId: { in: ["org1"] }, weekStartDate: { lte: weekStartUtc(date) }, dueDate: { gte: weekStartUtc(date) } },
    }));
  });

  it("orders open goals by deadline first, so a carried-over goal due tomorrow stays in the top 3", async () => {
    const at = (week: string, due: string) => ({ weekStartDate: new Date(`${week}T00:00Z`), dueDate: new Date(`${due}T00:00Z`) });
    prismaMock.weeklyGoal.findMany.mockResolvedValueOnce([
      { ...ROW, brandId: "org1", id: "sun-b", title: "B", ...at("2026-11-09", "2026-11-15") },
      { ...ROW, brandId: "org1", id: "sun-a", title: "A", ...at("2026-11-09", "2026-11-15") },
      { ...ROW, brandId: "org1", id: "fri", title: "C", ...at("2026-11-09", "2026-11-13") },
      { ...ROW, brandId: "org1", id: "carried", title: "D", ...at("2026-11-02", "2026-11-12") },
      { ...ROW, brandId: "org1", id: "tie-older-week", title: "E", ...at("2026-11-02", "2026-11-13") },
      { ...ROW, brandId: "org1", id: "done-old", title: "F", completedAt: new Date("2026-11-09T10:00Z"), ...at("2026-11-09", "2026-11-10") },
      { ...ROW, brandId: "org1", id: "done-new", title: "G", completedAt: new Date("2026-11-10T10:00Z"), ...at("2026-11-09", "2026-11-15") },
    ]);
    const [summary] = await getAssignedWeeklyGoalSummariesForMember("m1", new Date("2026-11-11T15:00Z"));
    expect(summary.goals.map((g) => g.id)).toEqual(["carried", "fri", "tie-older-week", "sun-a", "sun-b", "done-new", "done-old"]);
    expect(summary.upcoming.map((g) => g.id)).toEqual(["carried", "fri", "tie-older-week"]);
  });

  it("selects an API-created Wednesday-start goal in the week of November 9", async () => {
    const row = { ...ROW, id: "wednesday", brandId: "org1", weekStartDate: new Date("2026-11-04T00:00Z"), dueDate: new Date("2026-11-10T00:00Z") };
    prismaMock.weeklyGoal.findMany.mockImplementationOnce(async ({ where }) =>
      row.weekStartDate <= where.weekStartDate.lte && row.dueDate >= where.dueDate.gte ? [row] : [],
    );
    const summaries = await getAssignedWeeklyGoalSummariesForMember("m1", new Date("2026-11-09T00:00Z"));
    expect(summaries.flatMap((summary) => summary.goals).map((goal) => goal.id)).toEqual(["wednesday"]);
  });
});

describe.each([
  ["personal", (fields: { title?: string; weekStartDate?: string }) => updateWeeklyGoal("g1", "m1", fields)],
  ["assigned", (fields: { title?: string; weekStartDate?: string }) => updateAssignedWeeklyGoal("g1", "org1", "m1", fields)],
] as const)("%s goal ping resets", (_kind, update) => {
  // The stored row is a default goal: due on its week's Sunday.
  beforeEach(() => prismaMock.weeklyGoal.findFirst.mockResolvedValue({
    weekStartDate: new Date("2026-11-09T00:00Z"), dueDate: new Date("2026-11-15T00:00Z"),
  }));

  it("resets deadline pings when the week moves, preserving the new-goal ping", async () => {
    prismaMock.weeklyGoal.updateMany.mockResolvedValue({ count: 1 });
    await update({ weekStartDate: "2026-11-16" });
    expect(prismaMock.weeklyGoal.updateMany.mock.calls[0][0].data).toEqual({
      weekStartDate: new Date("2026-11-16T00:00Z"), dueDate: new Date("2026-11-22T00:00Z"),
      dueReminderSentAt: null, overdueSentAt: null, halfwayPingSentAt: null, dayBeforePingSentAt: null,
    });
  });

  it("leaves all ping timestamps alone for title-only edits", async () => {
    prismaMock.weeklyGoal.updateMany.mockResolvedValue({ count: 1 });
    await update({ title: "Updated" });
    expect(prismaMock.weeklyGoal.updateMany.mock.calls[0][0].data).toEqual({ title: "Updated" });
  });
});

describe.each([
  ["personal", { id: "g1", creatorId: "m1", brandId: null }, (fields: { title?: string; weekStartDate?: string }) => updateWeeklyGoal("g1", "m1", fields)],
  ["assigned", { id: "g1", brandId: "org1", creatorId: "m1" }, (fields: { title?: string; weekStartDate?: string }) => updateAssignedWeeklyGoal("g1", "org1", "m1", fields)],
] as const)("%s goal week move keeps the deadline offset", (_kind, where, update) => {
  it("moves a custom Friday deadline to the new week's Friday", async () => {
    prismaMock.weeklyGoal.findFirst.mockResolvedValue({
      weekStartDate: new Date("2026-11-09T00:00Z"), dueDate: new Date("2026-11-20T00:00Z"),
    });
    prismaMock.weeklyGoal.updateMany.mockResolvedValue({ count: 1 });
    expect(await update({ weekStartDate: "2026-11-16" })).toBe(true);
    expect(prismaMock.weeklyGoal.findFirst).toHaveBeenCalledExactlyOnceWith({
      where, select: { weekStartDate: true, dueDate: true },
    });
    expect(prismaMock.weeklyGoal.updateMany).toHaveBeenCalledExactlyOnceWith({
      where,
      data: expect.objectContaining({
        weekStartDate: new Date("2026-11-16T00:00Z"), dueDate: new Date("2026-11-27T00:00Z"),
        halfwayPingSentAt: null, dayBeforePingSentAt: null,
      }),
    });
  });

  it("writes nothing when the goal is not found", async () => {
    prismaMock.weeklyGoal.findFirst.mockResolvedValue(null);
    expect(await update({ weekStartDate: "2026-11-16" })).toBe(false);
    expect(prismaMock.weeklyGoal.updateMany).not.toHaveBeenCalled();
  });
});

describe("updateWeeklyGoal", () => {
  it("ownership-guards personal goals", async () => {
    prismaMock.weeklyGoal.updateMany.mockResolvedValue({ count: 1 });
    expect(await updateWeeklyGoal("g1", "m1", { title: "X" })).toBe(true);
    expect(prismaMock.weeklyGoal.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "g1", creatorId: "m1", brandId: null } }),
    );
  });
});

describe("setWeeklyGoalCompletion", () => {
  it("allows creator to complete assigned goals", async () => {
    prismaMock.weeklyGoal.updateMany.mockResolvedValue({ count: 1 });
    await setWeeklyGoalCompletion("g1", "m1", true, NOW);
    expect(prismaMock.weeklyGoal.updateMany).toHaveBeenCalled();
  });

  it("a creator completing their OWN goal writes completedByUserId: null (self-completion, never attributed)", async () => {
    prismaMock.weeklyGoal.updateMany.mockResolvedValue({ count: 1 });
    await setWeeklyGoalCompletion("g1", "m1", true, NOW);
    expect(prismaMock.weeklyGoal.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { completedAt: NOW, completedByUserId: null } }),
    );
  });

  it("clears a stale leader attribution when the creator re-checks or unchecks the goal themselves", async () => {
    prismaMock.weeklyGoal.updateMany.mockResolvedValue({ count: 1 });
    await setWeeklyGoalCompletion("g1", "m1", false, NOW);
    expect(prismaMock.weeklyGoal.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { completedAt: null, completedByUserId: null } }),
    );
  });
});

describe("setWeeklyGoalCompletionForLeader", () => {
  it("a manager completing a creator's assigned goal scopes by org+creator and attributes to the leader", async () => {
    prismaMock.weeklyGoal.updateMany.mockResolvedValue({ count: 1 });
    const ok = await setWeeklyGoalCompletionForLeader("g1", "org1", "m1", true, "leader1", NOW);
    expect(ok).toBe(true);
    expect(prismaMock.weeklyGoal.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "g1", brandId: "org1", creatorId: "m1" }),
        data: { completedAt: NOW, completedByUserId: "leader1" },
      }),
    );
  });

  it("uncompleting clears attribution", async () => {
    prismaMock.weeklyGoal.updateMany.mockResolvedValue({ count: 1 });
    await setWeeklyGoalCompletionForLeader("g1", "org1", "m1", false, "leader1", NOW);
    expect(prismaMock.weeklyGoal.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { completedAt: null, completedByUserId: null } }),
    );
  });

  it("a goal that isn't this org's (wrong brandId) matches zero rows — false, not a throw", async () => {
    prismaMock.weeklyGoal.updateMany.mockResolvedValue({ count: 0 });
    expect(await setWeeklyGoalCompletionForLeader("g1", "org1", "m1", true, "leader1", NOW)).toBe(false);
  });

  it("never writes for a PERSONAL goal — the where clause always pins brandId to the caller's org", async () => {
    prismaMock.weeklyGoal.updateMany.mockResolvedValue({ count: 0 });
    await setWeeklyGoalCompletionForLeader("g1", "org1", "m1", true, "leader1", NOW);
    const where = prismaMock.weeklyGoal.updateMany.mock.calls[0][0].where;
    expect(where.brandId).toBe("org1");
  });
});

describe("getAssignedWeeklyGoalsForLeader — completedByName attribution", () => {
  it("resolves a leader-completed goal's completedByName in one batched query", async () => {
    prismaMock.weeklyGoal.findMany.mockResolvedValue([
      { ...ROW, id: "g1", brandId: "org1", completedAt: NOW, completedByUserId: "leader1" },
    ]);
    prismaMock.user.findMany.mockResolvedValue([{ id: "leader1", name: "Coach Sam" }]);
    const goals = await getAssignedWeeklyGoalsForLeader("org1", "m1", NOW);
    expect(goals[0].completedByUserId).toBe("leader1");
    expect(goals[0].completedByName).toBe("Coach Sam");
    expect(prismaMock.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ["leader1"] } } }),
    );
  });

  it("a self-completed goal (completedByUserId null) never queries for a name", async () => {
    prismaMock.weeklyGoal.findMany.mockResolvedValue([{ ...ROW, brandId: "org1", completedAt: NOW }]);
    const goals = await getAssignedWeeklyGoalsForLeader("org1", "m1", NOW);
    expect(goals[0].completedByUserId).toBeNull();
    expect(goals[0].completedByName).toBeNull();
    expect(prismaMock.user.findMany).not.toHaveBeenCalled();
  });
});

describe("deleteWeeklyGoal", () => {
  it("only deletes personal goals", async () => {
    prismaMock.weeklyGoal.deleteMany.mockResolvedValue({ count: 1 });
    await deleteWeeklyGoal("g1", "m1");
    expect(prismaMock.weeklyGoal.deleteMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "g1", creatorId: "m1", brandId: null } }),
    );
  });
});
