import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    selfTodo: {
      findMany: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  getSelfTodosForCreator,
  createSelfTodo,
  updateSelfTodo,
  setSelfTodoCompletion,
  deleteSelfTodo,
} from "@/lib/community/self-todos";

const DAY = 86_400_000;
const NOW = new Date("2026-06-20T12:00:00.000Z");

beforeEach(() => vi.clearAllMocks());

describe("getSelfTodosForCreator", () => {
  it("maps status from due date + completion; soonest-due incomplete first, done last", async () => {
    prismaMock.selfTodo.findMany.mockResolvedValue([
      { id: "done1", title: "Done", description: null, startDate: null, dueDate: new Date(NOW.getTime() - 9 * DAY), completedAt: new Date(NOW.getTime() - 8 * DAY) },
      { id: "due", title: "Due today", description: null, startDate: null, dueDate: NOW, completedAt: null },
      { id: "overdue", title: "Overdue", description: "x", startDate: new Date(NOW.getTime() - 4 * DAY), dueDate: new Date(NOW.getTime() - 2 * DAY), completedAt: null },
      { id: "upcoming", title: "Later", description: null, startDate: null, dueDate: new Date(NOW.getTime() + 5 * DAY), completedAt: null },
    ]);
    const todos = await getSelfTodosForCreator("m1", NOW);
    const byId = Object.fromEntries(todos.map((t) => [t.id, t.status]));
    expect(byId).toEqual({ overdue: "overdue", due: "due", upcoming: "upcoming", done1: "done" });
    expect(todos.map((t) => t.id)).toEqual(["overdue", "due", "upcoming", "done1"]);
    expect(todos.find((t) => t.id === "overdue")!.startDate).not.toBeNull();
    expect(todos.find((t) => t.id === "due")!.startDate).toBeNull();
  });

  it("scopes the lookup to the owner creatorId", async () => {
    prismaMock.selfTodo.findMany.mockResolvedValue([]);
    await getSelfTodosForCreator("owner-x", NOW);
    expect(prismaMock.selfTodo.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { creatorId: "owner-x" } }),
    );
  });

  it("returns [] for a creator with no to-dos", async () => {
    prismaMock.selfTodo.findMany.mockResolvedValue([]);
    expect(await getSelfTodosForCreator("m1", NOW)).toEqual([]);
  });
});

describe("createSelfTodo", () => {
  it("creates a single-day to-do (null startDate) scoped to the creator", async () => {
    prismaMock.selfTodo.create.mockResolvedValue({
      id: "new", title: "Ship it", description: null, startDate: null,
      dueDate: new Date("2026-07-01T00:00:00.000Z"), completedAt: null,
    });
    const view = await createSelfTodo("m1", { title: "Ship it", dueDate: "2026-07-01T00:00:00.000Z" }, NOW);
    expect(prismaMock.selfTodo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          creatorId: "m1",
          title: "Ship it",
          description: null,
          startDate: null,
          dueDate: new Date("2026-07-01T00:00:00.000Z"),
        }),
      }),
    );
    expect(view).toMatchObject({ id: "new", title: "Ship it", startDate: null, status: "upcoming" });
  });

  it("creates a ranged to-do (startDate + description preserved)", async () => {
    prismaMock.selfTodo.create.mockResolvedValue({
      id: "r", title: "Range", description: "note",
      startDate: new Date("2026-06-25T00:00:00.000Z"),
      dueDate: new Date("2026-06-30T00:00:00.000Z"), completedAt: null,
    });
    await createSelfTodo(
      "m1",
      { title: "Range", description: "note", startDate: "2026-06-25T00:00:00.000Z", dueDate: "2026-06-30T00:00:00.000Z" },
      NOW,
    );
    expect(prismaMock.selfTodo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          startDate: new Date("2026-06-25T00:00:00.000Z"),
          description: "note",
        }),
      }),
    );
  });
});

describe("updateSelfTodo", () => {
  it("ownership-guards via updateMany scoped to creatorId; reports matched", async () => {
    prismaMock.selfTodo.updateMany.mockResolvedValue({ count: 1 });
    const ok = await updateSelfTodo("t1", "m1", { title: "Renamed" });
    expect(ok).toBe(true);
    expect(prismaMock.selfTodo.updateMany).toHaveBeenCalledWith({
      where: { id: "t1", creatorId: "m1" },
      data: { title: "Renamed" },
    });
  });

  it("distinguishes undefined (leave) from null (clear) for description + startDate", async () => {
    prismaMock.selfTodo.updateMany.mockResolvedValue({ count: 1 });
    // description omitted (undefined) → not in the data payload
    await updateSelfTodo("t1", "m1", { startDate: null });
    expect(prismaMock.selfTodo.updateMany).toHaveBeenCalledWith({
      where: { id: "t1", creatorId: "m1" },
      data: { startDate: null },
    });
    vi.clearAllMocks();
    prismaMock.selfTodo.updateMany.mockResolvedValue({ count: 1 });
    // description null → cleared
    await updateSelfTodo("t1", "m1", { description: null });
    expect(prismaMock.selfTodo.updateMany).toHaveBeenCalledWith({
      where: { id: "t1", creatorId: "m1" },
      data: { description: null },
    });
  });

  it("no-ops (returns false, no DB call) when no fields are provided", async () => {
    const ok = await updateSelfTodo("t1", "m1", {});
    expect(ok).toBe(false);
    expect(prismaMock.selfTodo.updateMany).not.toHaveBeenCalled();
  });

  it("returns false when no row matched (not owned)", async () => {
    prismaMock.selfTodo.updateMany.mockResolvedValue({ count: 0 });
    expect(await updateSelfTodo("t1", "stranger", { title: "x" })).toBe(false);
  });
});

describe("setSelfTodoCompletion", () => {
  it("ownership-guards the toggle and stamps completedAt", async () => {
    prismaMock.selfTodo.updateMany.mockResolvedValue({ count: 1 });
    const ok = await setSelfTodoCompletion("t1", "m1", true, NOW);
    expect(ok).toBe(true);
    expect(prismaMock.selfTodo.updateMany).toHaveBeenCalledWith({
      where: { id: "t1", creatorId: "m1" },
      data: { completedAt: NOW },
    });
  });

  it("clears completion when toggled off", async () => {
    prismaMock.selfTodo.updateMany.mockResolvedValue({ count: 1 });
    await setSelfTodoCompletion("t1", "m1", false, NOW);
    expect(prismaMock.selfTodo.updateMany).toHaveBeenCalledWith({
      where: { id: "t1", creatorId: "m1" },
      data: { completedAt: null },
    });
  });

  it("returns false when no row matched (not owned)", async () => {
    prismaMock.selfTodo.updateMany.mockResolvedValue({ count: 0 });
    expect(await setSelfTodoCompletion("t1", "stranger", true, NOW)).toBe(false);
  });
});

describe("deleteSelfTodo", () => {
  it("ownership-guards via deleteMany scoped to creatorId", async () => {
    prismaMock.selfTodo.deleteMany.mockResolvedValue({ count: 1 });
    const ok = await deleteSelfTodo("t1", "m1");
    expect(ok).toBe(true);
    expect(prismaMock.selfTodo.deleteMany).toHaveBeenCalledWith({
      where: { id: "t1", creatorId: "m1" },
    });
  });

  it("returns false when no row matched (not owned)", async () => {
    prismaMock.selfTodo.deleteMany.mockResolvedValue({ count: 0 });
    expect(await deleteSelfTodo("t1", "stranger")).toBe(false);
  });
});
