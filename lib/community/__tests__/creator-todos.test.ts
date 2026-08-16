import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    creatorTodo: { findMany: vi.fn(), updateMany: vi.fn() },
    brandMembership: { findMany: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  getCreatorTodosForLeader,
  getCreatorTodoSummariesForMember,
  setCreatorTodoCompletion,
} from "@/lib/community/creator-todos";

const DAY = 86_400_000;
const NOW = new Date("2026-06-20T12:00:00.000Z");

beforeEach(() => vi.clearAllMocks());

describe("getCreatorTodosForLeader", () => {
  it("maps status from the due date + completion, soonest-due incomplete first then done last", async () => {
    prismaMock.creatorTodo.findMany.mockResolvedValue([
      { id: "done1", title: "Done", description: null, startDate: null, dueDate: new Date(NOW.getTime() - 9 * DAY), completedAt: new Date(NOW.getTime() - 8 * DAY) },
      { id: "due", title: "Due today", description: null, startDate: null, dueDate: NOW, completedAt: null },
      { id: "overdue", title: "Overdue", description: "x", startDate: new Date(NOW.getTime() - 4 * DAY), dueDate: new Date(NOW.getTime() - 2 * DAY), completedAt: null },
      { id: "upcoming", title: "Later", description: null, startDate: null, dueDate: new Date(NOW.getTime() + 5 * DAY), completedAt: null },
    ]);
    const todos = await getCreatorTodosForLeader("c1", "m1", NOW);
    const byId = Object.fromEntries(todos.map((t) => [t.id, t.status]));
    expect(byId).toEqual({ overdue: "overdue", due: "due", upcoming: "upcoming", done1: "done" });
    // Order: incomplete soonest-due first (overdue, due, upcoming), done last.
    expect(todos.map((t) => t.id)).toEqual(["overdue", "due", "upcoming", "done1"]);
    // A range carries startDate; a single-day to-do has startDate null.
    expect(todos.find((t) => t.id === "overdue")!.startDate).not.toBeNull();
    expect(todos.find((t) => t.id === "due")!.startDate).toBeNull();
  });
});

describe("getCreatorTodoSummariesForMember", () => {
  it("groups by community a member still belongs to, with done/total + upcoming", async () => {
    prismaMock.brandMembership.findMany.mockResolvedValue([
      { brandId: "c1", brand: { name: "Coach", brandName: "Cool Co" } },
    ]);
    prismaMock.creatorTodo.findMany.mockResolvedValue([
      { id: "a", brandId: "c1", title: "A", description: null, startDate: null, dueDate: new Date(NOW.getTime() + DAY), completedAt: null },
      { id: "b", brandId: "c1", title: "B", description: null, startDate: null, dueDate: new Date(NOW.getTime() - DAY), completedAt: new Date(NOW.getTime() - DAY) },
    ]);
    const summaries = await getCreatorTodoSummariesForMember("m1", NOW);
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({ communityId: "c1", communityName: "Cool Co", total: 2, done: 1 });
    expect(summaries[0].upcoming.map((t) => t.id)).toEqual(["a"]); // only the incomplete one
    // The membership query scopes the to-do lookup to communities still joined.
    expect(prismaMock.creatorTodo.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ creatorId: "m1", brandId: { in: ["c1"] } }) }),
    );
  });

  it("returns [] when the member belongs to no communities", async () => {
    prismaMock.brandMembership.findMany.mockResolvedValue([]);
    expect(await getCreatorTodoSummariesForMember("m1", NOW)).toEqual([]);
    expect(prismaMock.creatorTodo.findMany).not.toHaveBeenCalled();
  });
});

describe("setCreatorTodoCompletion", () => {
  // The expected `where` gained the ORG-WIDE To-Dos + Weekly Goals master-toggle
  // filter (owner, 2026-08-09). STRENGTHENED, not relaxed: the ownership pin is
  // unchanged and the new conjunct is asserted alongside it, so this stays the
  // place a lost ownership scope OR a lost feature gate is caught. `{ not: false }`
  // (rather than `true`) is the fail-open convention — a NULL/absent column still
  // lets the member check their to-do off.
  const ORG_ENABLED = {
    brand: {
      todosAndWeeklyGoalsEnabled: { not: false },
      showMemberDashboardTodos: { not: false },
    },
  };

  it("ownership-guards the toggle (updateMany scoped to creatorId) and reports success", async () => {
    prismaMock.creatorTodo.updateMany.mockResolvedValue({ count: 1 });
    const ok = await setCreatorTodoCompletion("t1", "m1", true, NOW);
    expect(ok).toBe(true);
    expect(prismaMock.creatorTodo.updateMany).toHaveBeenCalledWith({
      where: { id: "t1", creatorId: "m1", ...ORG_ENABLED },
      data: { completedAt: NOW },
    });
  });

  it("returns false when no row matched (not found / not owned / org disabled)", async () => {
    prismaMock.creatorTodo.updateMany.mockResolvedValue({ count: 0 });
    expect(await setCreatorTodoCompletion("t1", "stranger", true, NOW)).toBe(false);
  });

  it("clears completion when toggled off", async () => {
    prismaMock.creatorTodo.updateMany.mockResolvedValue({ count: 1 });
    await setCreatorTodoCompletion("t1", "m1", false, NOW);
    expect(prismaMock.creatorTodo.updateMany).toHaveBeenCalledWith({
      where: { id: "t1", creatorId: "m1", ...ORG_ENABLED },
      data: { completedAt: null },
    });
  });

  it("the org gate is a REAL conjunct, not an empty object (the guard can fail)", () => {
    // A refactor that dropped the filter but kept the spread would silently
    // turn every assertion above into `where: { id, creatorId }` again.
    expect(Object.keys(ORG_ENABLED)).toEqual(["brand"]);
    expect(ORG_ENABLED.brand.todosAndWeeklyGoalsEnabled).toEqual({ not: false });
    expect(ORG_ENABLED.brand.showMemberDashboardTodos).toEqual({ not: false });
  });
});
