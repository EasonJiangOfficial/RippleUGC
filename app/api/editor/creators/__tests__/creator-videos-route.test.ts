/**
 * Tests for GET /api/editor/creators/[id]/videos — per-student editor read.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mockRequireEditor = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/auth", () => ({ requireEditor: () => mockRequireEditor() }));

const mockGetEditorStudentVideos = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/videos", () => ({
  getEditorStudentVideos: (...args: unknown[]) => mockGetEditorStudentVideos(...args),
}));

import { GET } from "../[id]/videos/route";

function call(id: string) {
  return GET(new Request(`http://localhost/api/editor/creators/${id}/videos`), {
    params: Promise.resolve({ id }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/editor/creators/[id]/videos — auth + IDOR", () => {
  it("non-editor session → requireEditor error verbatim, no data read", async () => {
    mockRequireEditor.mockResolvedValue({
      creatorUserIds: null,
      error: NextResponse.json({ error: "Editor access required" }, { status: 403 }),
    });

    const res = await call("cA");
    expect(res.status).toBe(403);
    expect(mockGetEditorStudentVideos).not.toHaveBeenCalled();
  });

  it("id NOT in assignment scope → 404, never queries student videos", async () => {
    mockRequireEditor.mockResolvedValue({
      userId: "ed1",
      brandId: "org1",
      creatorUserIds: ["cB"],
      error: null,
    });

    const res = await call("cA");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Student not found" });
    expect(mockGetEditorStudentVideos).not.toHaveBeenCalled();
  });
});

describe("GET /api/editor/creators/[id]/videos — scoped read", () => {
  it("passes assignment list + id into getEditorStudentVideos", async () => {
    mockRequireEditor.mockResolvedValue({
      userId: "ed1",
      brandId: "org1",
      creatorUserIds: ["cA", "cB"],
      error: null,
    });
    mockGetEditorStudentVideos.mockResolvedValue({
      student: { id: "cA", name: "Ann", email: "a@x.com", image: null },
      videos: [],
    });

    await call("cA");
    expect(mockGetEditorStudentVideos).toHaveBeenCalledWith(["cA", "cB"], "cA");
  });

  it("returns student + videos; money fields stripped from wire", async () => {
    mockRequireEditor.mockResolvedValue({
      userId: "ed1",
      brandId: "org1",
      creatorUserIds: ["cA"],
      error: null,
    });
    mockGetEditorStudentVideos.mockResolvedValue({
      student: { id: "cA", name: "Ann", email: "a@x.com", image: null },
      videos: [
        {
          id: "p1",
          description: "cap",
          script: null,
          editorState: "IN_PROGRESS",
          scheduledAt: "2026-07-03T00:00:00.000Z",
          campaign: null,
          video: null,
        },
      ],
    });

    const res = await call("cA");
    expect(res.status).toBe(200);
    const raw = JSON.stringify(await res.json());
    expect(raw).toContain("p1");
    expect(raw.toLowerCase()).not.toMatch(/pay|earn|payout|revenue/);
  });
});
