/**
 * The daily to-do + weekly-goal reminder sweeps skip an org that switched the
 * To-Dos + Weekly Goals MASTER toggle off (owner, 2026-08-09).
 *
 * "Out of effect" has to include SENDING — the same rule `alertsEnabled` already
 * follows for the trend crons. Both sweeps enforce it in their TOP-LEVEL query
 * (rather than filtering in JS afterwards), so a disabled org's rows are never
 * loaded at all; these cases assert the shape of that query, plus the one thing
 * that must NOT be swept away with it: a creator's own personal weekly goals.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockTodoFindMany = vi.fn();
const mockGoalFindMany = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    creatorTodo: { findMany: (a: unknown) => mockTodoFindMany(a), update: vi.fn() },
    weeklyGoal: { findMany: (a: unknown) => mockGoalFindMany(a), update: vi.fn() },
    brandMembership: { findMany: vi.fn().mockResolvedValue([]) },
  },
}));
vi.mock("@/lib/email/outbox", () => ({ enqueueEmail: vi.fn() }));
vi.mock("@/lib/notification-service", () => ({
  notifyTodoReminder: vi.fn(),
  notifyWeeklyGoalReminder: vi.fn(),
}));
vi.mock("@/lib/community/roadmap-managers", () => ({
  resolveRoadmapManagers: vi.fn().mockResolvedValue({
    communityName: "X",
    managers: [],
  }),
}));

import { runCreatorTodoReminders } from "@/worker/creator-todo-reminders";
import { runWeeklyGoalReminders } from "@/worker/weekly-goal-reminders";

const NOW = new Date("2026-08-12T14:00:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
  mockTodoFindMany.mockResolvedValue([]);
  mockGoalFindMany.mockResolvedValue([]);
});

describe("runCreatorTodoReminders", () => {
  it("selects only to-dos whose ORG still has the feature on", async () => {
    await runCreatorTodoReminders(NOW);
    expect(mockTodoFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          brand: { todosAndWeeklyGoalsEnabled: { not: false } },
        }),
      }),
    );
  });

  it("keeps its pre-existing due/incomplete filters (the gate is additive)", async () => {
    await runCreatorTodoReminders(NOW);
    const where = mockTodoFindMany.mock.calls[0][0].where;
    expect(where.completedAt).toBeNull();
    expect(where.dueDate).toBeTruthy();
  });
});

describe("runWeeklyGoalReminders", () => {
  it("selects personal goals unconditionally and assigned goals only from enabled orgs", async () => {
    await runWeeklyGoalReminders(NOW);
    const where = mockGoalFindMany.mock.calls[0][0].where;
    expect(where.OR).toEqual([
      { brandId: null },
      { brand: { todosAndWeeklyGoalsEnabled: { not: false } } },
    ]);
  });

  it("keeps its pre-existing due/incomplete filters (the gate is additive)", async () => {
    await runWeeklyGoalReminders(NOW);
    const where = mockGoalFindMany.mock.calls[0][0].where;
    expect(where.completedAt).toBeNull();
    expect(where.dueDate).toBeTruthy();
  });
});
