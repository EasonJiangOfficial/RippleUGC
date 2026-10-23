import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  scheduledPost: { findMany: vi.fn(), count: vi.fn() },
  editRequest: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  computeAvgRevisionsPerVideo,
  getEditorSelfPerformance,
} from "@/lib/editor/analytics";

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.scheduledPost.findMany.mockResolvedValue([
    {
      editedByUserId: "ed-1",
      editorState: "DONE",
      editStartedAt: new Date(0),
      editDoneAt: new Date(10 * 60_000),
      editRevisionCount: 2,
    },
    {
      editedByUserId: "ed-1",
      editorState: "DONE",
      editStartedAt: new Date(0),
      editDoneAt: new Date(20 * 60_000),
      editRevisionCount: 0,
    },
  ]);
  mockPrisma.scheduledPost.count.mockResolvedValue(2);
  mockPrisma.editRequest.findMany.mockResolvedValue([]);
});

describe("computeAvgRevisionsPerVideo", () => {
  it("returns null for an empty set", () => {
    expect(computeAvgRevisionsPerVideo([])).toBeNull();
  });

  it("averages editRevisionCount across rows", () => {
    expect(
      computeAvgRevisionsPerVideo([
        { editRevisionCount: 2 },
        { editRevisionCount: 0 },
      ]),
    ).toBe(1);
  });
});

describe("getEditorSelfPerformance", () => {
  it("short-circuits on empty assignments", async () => {
    const out = await getEditorSelfPerformance("ed-1", []);
    expect(out.assignedStudents).toBe(0);
    expect(out.avgRevisionsPerVideo).toBeNull();
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
  });

  it("scopes DONE rows to the acting editor + assigned creators", async () => {
    await getEditorSelfPerformance("ed-1", ["cA"], { since: new Date("2026-06-01") });

    const where = mockPrisma.scheduledPost.findMany.mock.calls[0][0].where;
    expect(where.editedByUserId).toBe("ed-1");
    expect(where.userId).toEqual({ in: ["cA"] });
    expect(where.editorState).toBe("DONE");
  });

  it("returns in-editing count, assigned student total, and avg revisions", async () => {
    const out = await getEditorSelfPerformance("ed-1", ["cA", "cB"]);
    expect(out.inEditingNow).toBe(2);
    expect(out.assignedStudents).toBe(2);
    expect(out.videosEdited).toBe(2);
    expect(out.avgRevisionsPerVideo).toBe(1);
  });
});
