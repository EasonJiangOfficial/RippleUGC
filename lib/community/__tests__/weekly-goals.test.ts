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
  createWeeklyGoal,
  createAssignedWeeklyGoal,
  updateWeeklyGoal,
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
      expect.objectContaining({ data: expect.objectContaining({ brandId: "org1", creatorId: "m1" }) }),
    );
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
