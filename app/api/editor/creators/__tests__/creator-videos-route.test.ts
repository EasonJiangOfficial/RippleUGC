/**
 * Tests for GET /api/editor/creators/[id]/videos — per-student editor read.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mockGetEditorStudentVideos = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/videos", () => ({
  getEditorStudentVideos: (...args: unknown[]) => mockGetEditorStudentVideos(...args),
}));

const mockRequireEditor = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/auth", () => ({ requireEditor: () => mockRequireEditor() }));

import { GET } from "../[id]/videos/route";

function call(id: string) {
  return GET(new Request(`http://localhost/api/editor/creators/${id}/videos`), {
    params: Promise.resolve({ id }),
  });
}

function editorOk(creatorUserIds: string[]) {
  return { userId: "ed1", brandId: "org1", creatorUserIds, error: null };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetEditorStudentVideos.mockResolvedValue({
    student: { id: "cA", name: "Ann", email: "a@x.com", image: null },
    videos: [],
  });
});

describe("GET /api/editor/creators/[id]/videos — auth + IDOR", () => {
  it("non-editor session → requireEditor error, no data read", async () => {
    mockRequireEditor.mockResolvedValue({
      creatorUserIds: null,
      error: NextResponse.json({ error: "Editor access required" }, { status: 403 }),
    });

    const res = await call("cA");
    expect(res.status).toBe(403);
    expect(mockGetEditorStudentVideos).not.toHaveBeenCalled();
  });

  it("id NOT in assignment scope → 404, no data read", async () => {
    mockRequireEditor.mockResolvedValue(editorOk(["cB"]));

    const res = await call("cA");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Student not found" });
    expect(mockGetEditorStudentVideos).not.toHaveBeenCalled();
  });

  it("assigned id whose student vanished → 404", async () => {
    mockRequireEditor.mockResolvedValue(editorOk(["cA"]));
    mockGetEditorStudentVideos.mockResolvedValue(null);

    const res = await call("cA");
    expect(res.status).toBe(404);
  });
});

describe("GET /api/editor/creators/[id]/videos — scoped read", () => {
  it("delegates to getEditorStudentVideos with assignment scope + id", async () => {
    mockRequireEditor.mockResolvedValue(editorOk(["cA", "cB"]));

    await call("cA");

    expect(mockGetEditorStudentVideos).toHaveBeenCalledWith(["cA", "cB"], "cA");
  });

  it("returns student header + videos", async () => {
    mockRequireEditor.mockResolvedValue(editorOk(["cA"]));
    mockGetEditorStudentVideos.mockResolvedValue({
      student: { id: "cA", name: "Ann", email: "a@x.com", image: null },
      videos: [
        {
          id: "post-1",
          description: "caption",
          script: null,
          editorState: "NOT_STARTED",
          scheduledAt: "2026-07-03T00:00:00.000Z",
          campaign: null,
          video: null,
        },
      ],
    });

    const res = await call("cA");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.student.id).toBe("cA");
    expect(body.videos).toHaveLength(1);
    expect(JSON.stringify(body)).not.toMatch(/pay|earn|payout/i);
  });
});
