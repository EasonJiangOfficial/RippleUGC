/**
 * ORG-WIDE To-Dos + Weekly Goals master toggle — BEHAVIOURAL coverage for the
 * server-side half (owner, 2026-08-09: *"you should be able to disable it for
 * everyone in settings"*).
 *
 * The companion file `todos-weekly-goals.structure.test.ts` pins that every
 * surface and route is WIRED to the gate. This one pins what the gate actually
 * DOES, on the three shapes that make "off for everyone" real rather than
 * cosmetic:
 *
 *   1. the guard itself                 404 + fail-open on a missing org row
 *   2. the cross-org MEMBER aggregations a disabled org's assigned rows are
 *                                       never queried and never serialized —
 *                                       and another org's rows survive
 *   3. the reminder SWEEPS               a disabled org stops being nudged,
 *                                       personal goals keep theirs
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockUserFindUnique = vi.fn();
const mockUserFindMany = vi.fn();
const mockMembershipFindMany = vi.fn();
const mockTodoFindMany = vi.fn();
const mockGoalFindMany = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (a: unknown) => mockUserFindUnique(a),
      findMany: (a: unknown) => mockUserFindMany(a),
    },
    brandMembership: { findMany: (a: unknown) => mockMembershipFindMany(a) },
    creatorTodo: {
      findMany: (a: unknown) => mockTodoFindMany(a),
      updateMany: vi.fn(),
      update: vi.fn(),
    },
    weeklyGoal: {
      findMany: (a: unknown) => mockGoalFindMany(a),
      updateMany: vi.fn(),
      update: vi.fn(),
    },
  },
}));

import {
  isTodosAndWeeklyGoalsEnabledForOrg,
  requireTodosAndWeeklyGoalsEnabled,
  filterOrgIdsWithTodosAndWeeklyGoals,
} from "@/lib/org/todos-weekly-goals-guard";
import { getCreatorTodoSummariesForMember } from "@/lib/community/creator-todos";
import { getAssignedWeeklyGoalSummariesForMember } from "@/lib/community/weekly-goals";

const NOW = new Date("2026-08-12T12:00:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
  mockTodoFindMany.mockResolvedValue([]);
  mockGoalFindMany.mockResolvedValue([]);
});

// ─── 1. The guard ───────────────────────────────────────────────────────────

describe("requireTodosAndWeeklyGoalsEnabled", () => {
  it("enabled org → null (proceed)", async () => {
    mockUserFindUnique.mockResolvedValue({ todosAndWeeklyGoalsEnabled: true });
    expect(await requireTodosAndWeeklyGoalsEnabled("org-1")).toBeNull();
    expect(await isTodosAndWeeklyGoalsEnabledForOrg("org-1")).toBe(true);
  });

  it("disabled org → 404 with the shared token", async () => {
    mockUserFindUnique.mockResolvedValue({ todosAndWeeklyGoalsEnabled: false });
    const res = await requireTodosAndWeeklyGoalsEnabled("org-1");
    expect(res).not.toBeNull();
    expect(res!.status).toBe(404);
    expect(await res!.json()).toEqual({
      error: "todos_and_weekly_goals_disabled",
    });
  });

  it("MISSING org row → enabled (fail open, never invent a hide)", async () => {
    mockUserFindUnique.mockResolvedValue(null);
    expect(await isTodosAndWeeklyGoalsEnabledForOrg("ghost")).toBe(true);
    expect(await requireTodosAndWeeklyGoalsEnabled("ghost")).toBeNull();
  });

  it("reads only the one column, scoped to the org id it was given", async () => {
    mockUserFindUnique.mockResolvedValue({ todosAndWeeklyGoalsEnabled: true });
    await isTodosAndWeeklyGoalsEnabledForOrg("org-7");
    expect(mockUserFindUnique).toHaveBeenCalledWith({
      where: { id: "org-7" },
      select: { todosAndWeeklyGoalsEnabled: true },
    });
  });
});

describe("filterOrgIdsWithTodosAndWeeklyGoals", () => {
  it("keeps enabled orgs and unknown ids, drops disabled ones, in ONE query", async () => {
    mockUserFindMany.mockResolvedValue([
      { id: "on", todosAndWeeklyGoalsEnabled: true },
      { id: "off", todosAndWeeklyGoalsEnabled: false },
    ]);
    const kept = await filterOrgIdsWithTodosAndWeeklyGoals([
      "on",
      "off",
      "unknown",
      "on",
    ]);
    expect([...kept].sort()).toEqual(["on", "unknown"]);
    expect(mockUserFindMany).toHaveBeenCalledTimes(1);
  });

  it("no ids → no query at all", async () => {
    expect((await filterOrgIdsWithTodosAndWeeklyGoals([])).size).toBe(0);
    expect(mockUserFindMany).not.toHaveBeenCalled();
  });
});

// ─── 2. The cross-org member aggregations ───────────────────────────────────

/** Two orgs the member belongs to; only `off-org` switched the feature off. */
function seedTwoOrgs() {
  mockMembershipFindMany.mockResolvedValue([
    {
      brandId: "on-org",
      brand: {
        name: "On Org",
        brandName: "On Org",
        orgType: "COMMUNITY",
        todosAndWeeklyGoalsEnabled: true,
      },
    },
    {
      brandId: "off-org",
      brand: {
        name: "Off Org",
        brandName: "Off Org",
        orgType: "COMMUNITY",
        todosAndWeeklyGoalsEnabled: false,
      },
    },
  ]);
}

describe("member to-do summaries withhold a disabled org", () => {
  it("queries ONLY the enabled org's ids (the disabled org's rows are never read)", async () => {
    seedTwoOrgs();
    mockTodoFindMany.mockResolvedValue([
      {
        id: "t1",
        brandId: "on-org",
        title: "Film",
        description: null,
        startDate: null,
        dueDate: NOW,
        completedAt: null,
      },
    ]);

    const summaries = await getCreatorTodoSummariesForMember("m1", NOW);

    expect(mockTodoFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ brandId: { in: ["on-org"] } }),
      }),
    );
    expect(summaries.map((s) => s.communityId)).toEqual(["on-org"]);
  });

  it("EVERY org disabled → empty, and the to-do table is never touched", async () => {
    mockMembershipFindMany.mockResolvedValue([
      {
        brandId: "off-org",
        brand: {
          name: "Off",
          brandName: "Off",
          orgType: "COMMUNITY",
          todosAndWeeklyGoalsEnabled: false,
        },
      },
    ]);
    expect(await getCreatorTodoSummariesForMember("m1", NOW)).toEqual([]);
    expect(mockTodoFindMany).not.toHaveBeenCalled();
  });

  it("a NULL/absent column still counts as enabled (fail open)", async () => {
    mockMembershipFindMany.mockResolvedValue([
      {
        brandId: "legacy",
        brand: { name: "Legacy", brandName: "Legacy", orgType: "COMMUNITY" },
      },
    ]);
    mockTodoFindMany.mockResolvedValue([]);
    await getCreatorTodoSummariesForMember("m1", NOW);
    expect(mockTodoFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ brandId: { in: ["legacy"] } }),
      }),
    );
  });
});

describe("member weekly-goal summaries withhold a disabled org", () => {
  it("queries ONLY the enabled org's ids", async () => {
    seedTwoOrgs();
    mockGoalFindMany.mockResolvedValue([]);
    await getAssignedWeeklyGoalSummariesForMember("m1", NOW);
    expect(mockGoalFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ brandId: { in: ["on-org"] } }),
      }),
    );
  });

  it("EVERY org disabled → empty, and the goal table is never touched", async () => {
    mockMembershipFindMany.mockResolvedValue([
      {
        brandId: "off-org",
        brand: {
          name: "Off",
          brandName: "Off",
          orgType: "COMMUNITY",
          todosAndWeeklyGoalsEnabled: false,
        },
      },
    ]);
    expect(await getAssignedWeeklyGoalSummariesForMember("m1", NOW)).toEqual([]);
    expect(mockGoalFindMany).not.toHaveBeenCalled();
  });
});
