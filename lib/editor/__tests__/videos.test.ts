/**
 * Tests for `getEditorStudents` — the editor read path.
 *
 * Pinned:
 *  - Only creative-phase EDITING rows are queried (the editor never sees
 *    FILMING / FEEDBACK / POSTED rows), and the read is scoped to the passed
 *    creatorUserIds.
 *  - editorState is surfaced on each row.
 *  - Empty assignment set short-circuits with no DB read.
 *  - MONEY-FREE: the projected row carries no earnings key.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/storage", () => ({
  getPublicUrl: (p: string) => `https://cdn.example.com/${p}`,
}));

const mockPrisma = vi.hoisted(() => ({
  user: { findMany: vi.fn(), findUnique: vi.fn() },
  scheduledPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { getEditorStudents, getEditorStudentVideos } from "@/lib/editor/videos";

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.user.findMany.mockResolvedValue([
    { id: "creator-a", name: "Ann", email: "ann@x.com", image: null },
  ]);
  mockPrisma.scheduledPost.findMany.mockResolvedValue([
    {
      id: "post-1",
      userId: "creator-a",
      description: "d",
      script: null,
      editorState: "IN_PROGRESS",
      scheduledAt: new Date("2026-07-03T00:00:00Z"),
      campaign: null,
      video: null,
    },
  ]);
});

describe("getEditorStudents", () => {
  it("queries ONLY EDITING rows, scoped to the passed creatorUserIds", async () => {
    await getEditorStudents(["creator-a", "creator-b"]);
    const where = mockPrisma.scheduledPost.findMany.mock.calls[0][0].where;
    expect(where.creativePhase).toBe("EDITING");
    expect(where.userId).toEqual({ in: ["creator-a", "creator-b"] });
  });

  it("surfaces editorState on each row", async () => {
    const students = await getEditorStudents(["creator-a"]);
    expect(students[0].videos[0].editorState).toBe("IN_PROGRESS");
  });

  it("short-circuits on an empty assignment set (no DB read)", async () => {
    const out = await getEditorStudents([]);
    expect(out).toEqual([]);
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
  });

  it("the projected row carries no earnings key (money-free)", async () => {
    const students = await getEditorStudents(["creator-a"]);
    const keys = Object.keys(students[0].videos[0]).join(" ").toLowerCase();
    expect(keys).not.toMatch(/pay|earn|payout|amount|money|price|revenue/);
  });
});


describe("getEditorStudentVideos", () => {
  it("returns null when creatorId is outside assignment scope (IDOR guard)", async () => {
    const out = await getEditorStudentVideos(["cB"], "cA");
    expect(out).toBeNull();
    expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("queries ONLY EDITING rows for the one creator", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: "cA",
      name: "Ann",
      email: "a@x.com",
      image: null,
    });
    mockPrisma.scheduledPost.findMany.mockResolvedValue([]);

    await getEditorStudentVideos(["cA"], "cA");
    expect(mockPrisma.scheduledPost.findMany.mock.calls[0][0].where).toEqual({
      userId: "cA",
      creativePhase: "EDITING",
    });
  });
});
