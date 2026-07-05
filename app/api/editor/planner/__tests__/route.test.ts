/**
 * Integration tests for GET /api/editor/planner — the editor restricted planner.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mockRequireEditor = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/auth", () => ({
  requireEditor: () => mockRequireEditor(),
}));

const mockGetEditorPlanner = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/planner", () => ({
  getEditorPlanner: (ids: string[]) => mockGetEditorPlanner(ids),
}));

import { GET } from "@/app/api/editor/planner/route";

function req(url = "http://localhost/api/editor/planner") {
  return new Request(url);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/editor/planner", () => {
  it("passes the guard's error through and never reads data (403 non-editor)", async () => {
    mockRequireEditor.mockResolvedValue({
      creatorUserIds: null,
      error: NextResponse.json({ error: "Editor access required" }, { status: 403 }),
    });

    const res = await GET(req());
    expect(res.status).toBe(403);
    expect(mockGetEditorPlanner).not.toHaveBeenCalled();
  });

  it("passes ONLY the guard's assigned creatorUserIds into the data layer (IDOR)", async () => {
    mockRequireEditor.mockResolvedValue({
      userId: "editor-1",
      brandId: "org-1",
      creatorUserIds: ["creator-a", "creator-b"],
      error: null,
    });
    mockGetEditorPlanner.mockResolvedValue({ campaigns: [], posts: [] });

    await GET(req());
    expect(mockGetEditorPlanner).toHaveBeenCalledWith(["creator-a", "creator-b"]);
  });

  it("scopes to a single creatorId when provided and assigned", async () => {
    mockRequireEditor.mockResolvedValue({
      userId: "editor-1",
      brandId: "org-1",
      creatorUserIds: ["creator-a", "creator-b"],
      error: null,
    });
    mockGetEditorPlanner.mockResolvedValue({ campaigns: [], posts: [] });

    await GET(req("http://localhost/api/editor/planner?creatorId=creator-b"));
    expect(mockGetEditorPlanner).toHaveBeenCalledWith(["creator-b"]);
  });

  it("returns 404 for creatorId outside assignments", async () => {
    mockRequireEditor.mockResolvedValue({
      userId: "editor-1",
      brandId: "org-1",
      creatorUserIds: ["creator-a"],
      error: null,
    });

    const res = await GET(req("http://localhost/api/editor/planner?creatorId=other"));
    expect(res.status).toBe(404);
    expect(mockGetEditorPlanner).not.toHaveBeenCalled();
  });

  it("returns the planner payload on success", async () => {
    mockRequireEditor.mockResolvedValue({
      userId: "editor-1",
      brandId: "org-1",
      creatorUserIds: ["creator-a"],
      error: null,
    });
    const payload = {
      campaigns: [{ id: "c1", name: "A", color: null, brandId: null, brand: null }],
      posts: [
        {
          id: "p1",
          status: "SCHEDULED",
          creativePhase: "EDITING",
          description: "cap",
          script: "scr",
          scheduledAt: "2026-07-03T09:00:00.000Z",
          campaignId: "c1",
          sortOrder: 1,
          editorState: "NOT_STARTED",
          video: null,
          referenceVideoType: null,
          referenceVideoId: null,
          referenceVideoSnapshot: null,
        },
      ],
    };
    mockGetEditorPlanner.mockResolvedValue(payload);

    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual(payload);
    expect(JSON.stringify(body).toLowerCase()).not.toMatch(
      /hashtag|"targets"|connectedaccount|payout|username|token/,
    );
  });
});
