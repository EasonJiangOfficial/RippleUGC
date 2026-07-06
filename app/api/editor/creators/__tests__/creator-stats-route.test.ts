/**
 * Tests for GET /api/editor/creators/[id]/stats — per-student editor stats.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mockGetEditorCreatorStats = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/creator-stats", () => ({
  getEditorCreatorStats: (...args: unknown[]) => mockGetEditorCreatorStats(...args),
}));

const mockRequireEditor = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/auth", () => ({ requireEditor: () => mockRequireEditor() }));

import { GET } from "../[id]/stats/route";

function call(id: string, period = "30d") {
  return GET(
    new Request(`http://localhost/api/editor/creators/${id}/stats?period=${period}`),
    { params: Promise.resolve({ id }) },
  );
}

function editorOk(creatorUserIds: string[]) {
  return { userId: "ed1", brandId: "org1", creatorUserIds, error: null };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetEditorCreatorStats.mockResolvedValue({
    videosEdited: 5,
    avgEditMs: 120000,
    inEditingNow: 2,
  });
});

describe("GET /api/editor/creators/[id]/stats — auth + IDOR", () => {
  it("non-editor session → requireEditor error, no data read", async () => {
    mockRequireEditor.mockResolvedValue({
      creatorUserIds: null,
      error: NextResponse.json({ error: "Editor access required" }, { status: 403 }),
    });

    const res = await call("cA");
    expect(res.status).toBe(403);
    expect(mockGetEditorCreatorStats).not.toHaveBeenCalled();
  });

  it("id NOT in assignment scope → 404, no data read", async () => {
    mockRequireEditor.mockResolvedValue(editorOk(["cB"]));

    const res = await call("cA");
    expect(res.status).toBe(404);
    expect(mockGetEditorCreatorStats).not.toHaveBeenCalled();
  });
});

describe("GET /api/editor/creators/[id]/stats — scoped read", () => {
  it("returns stats without money fields", async () => {
    mockRequireEditor.mockResolvedValue(editorOk(["cA"]));

    const res = await call("cA");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.stats.videosEdited).toBe(5);
    expect(body.period).toBe("30d");
    expect(JSON.stringify(body)).not.toMatch(/pay|earn|payout/i);
  });
});
