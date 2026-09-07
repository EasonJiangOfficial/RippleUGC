import { OUT_AT_EDITOR_WHERE } from "@/lib/posts/editor-hold";
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  scheduledPost: { findMany: vi.fn(), groupBy: vi.fn() },
  user: { findMany: vi.fn() },
}));
const mockGetEditorSelfPerformance = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/editor/analytics", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/editor/analytics")>();
  return {
    ...actual,
    getEditorSelfPerformance: (...args: unknown[]) =>
      mockGetEditorSelfPerformance(...args),
  };
});

import {
  getEditorDashboard,
  groupEditCompletionsByDay,
} from "@/lib/editor/dashboard";

beforeEach(() => {
  vi.clearAllMocks();
  mockGetEditorSelfPerformance.mockResolvedValue({
    videosEdited: 2,
    avgEditMs: 500_000,
    avgRevisionsPerVideo: 0.5,
    inEditingNow: 1,
    assignedStudents: 1,
  });
  mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
  mockPrisma.scheduledPost.groupBy.mockResolvedValue([]);
  mockPrisma.user.findMany.mockResolvedValue([
    { id: "cA", name: "Alice", email: "alice@test.com" },
  ]);
});

describe("groupEditCompletionsByDay", () => {
  it("zero-seeds missing days and counts completions per UTC day", () => {
    const trend = groupEditCompletionsByDay(
      [
        { editDoneAt: new Date("2026-07-01T15:00:00.000Z") },
        { editDoneAt: new Date("2026-07-01T20:00:00.000Z") },
        { editDoneAt: new Date("2026-07-03T10:00:00.000Z") },
        { editDoneAt: null },
      ],
      ["2026-07-01", "2026-07-02", "2026-07-03"],
    );

    expect(trend).toEqual([
      { date: "2026-07-01", count: 2 },
      { date: "2026-07-02", count: 0 },
      { date: "2026-07-03", count: 1 },
    ]);
  });
});

describe("getEditorDashboard", () => {
  it("short-circuits when there are no assigned students", async () => {
    const out = await getEditorDashboard("ed1", [], {
      since: new Date("2026-06-01"),
      period: "30d",
    });

    expect(out.byStudent).toEqual([]);
    expect(out.trend).toEqual([]);
    expect(out.queueSnapshot).toEqual({ NOT_STARTED: 0, IN_PROGRESS: 0 });
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
    expect(mockGetEditorSelfPerformance).toHaveBeenCalledWith("ed1", [], {
      since: expect.any(Date),
    });
  });

  it("scopes queries to the acting editor and assigned creators", async () => {
    await getEditorDashboard("ed1", ["cA"], {
      since: new Date("2026-06-01"),
      period: "7d",
    });

    const trendCall = mockPrisma.scheduledPost.findMany.mock.calls[0][0];
    expect(trendCall.where.editedByUserId).toBe("ed1");
    expect(trendCall.where.userId).toEqual({ in: ["cA"] });
    expect(trendCall.where.editorState).toBe("DONE");
  });

  it("builds editor queue snapshot from durable named editor jobs", async () => {
    mockPrisma.scheduledPost.findMany.mockImplementation((args: { where?: { OR?: unknown } }) => {
      if (args?.where?.OR === OUT_AT_EDITOR_WHERE.OR) {
        return Promise.resolve([
          { editorState: "NOT_STARTED" },
          { editorState: "IN_PROGRESS" },
          { editorState: "IN_PROGRESS" },
        ]);
      }
      return Promise.resolve([]);
    });

    const out = await getEditorDashboard("ed1", ["cA"], {
      since: new Date("2026-06-01"),
      period: "30d",
    });

    expect(out.queueSnapshot).toEqual({ NOT_STARTED: 1, IN_PROGRESS: 2 });
  });
});
