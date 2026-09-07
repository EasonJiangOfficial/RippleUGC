import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mockGetEditorSelfPerformance = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/analytics", () => ({
  getEditorSelfPerformance: (...args: unknown[]) => mockGetEditorSelfPerformance(...args),
}));

const mockRequireEditor = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/auth", () => ({ requireEditor: () => mockRequireEditor() }));

const mockGetEditorEarningsTotalSince = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/earnings", () => ({
  getEditorEarningsTotalSince: (...args: unknown[]) =>
    mockGetEditorEarningsTotalSince(...args),
}));

import { GET } from "../route";

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireEditor.mockResolvedValue({
    userId: "ed1",
    creatorUserIds: ["cA"],
    hasOrgRelationship: false,
    error: null,
  });
  mockGetEditorEarningsTotalSince.mockResolvedValue(0);
  mockGetEditorSelfPerformance.mockResolvedValue({
    videosEdited: 3,
    avgEditMs: 600_000,
    avgRevisionsPerVideo: 1,
    inEditingNow: 2,
    assignedStudents: 1,
  });
});

describe("GET /api/editor/performance", () => {
  it("returns 403 when not an editor", async () => {
    mockRequireEditor.mockResolvedValue({
      error: NextResponse.json({ error: "Editor access required" }, { status: 403 }),
    });

    const res = await GET(new Request("http://localhost/api/editor/performance"));
    expect(res.status).toBe(403);
    expect(mockGetEditorSelfPerformance).not.toHaveBeenCalled();
  });

  it("returns self-scoped performance for default 30d period", async () => {
    const res = await GET(new Request("http://localhost/api/editor/performance"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.period).toBe("30d");
    expect(body.performance.videosEdited).toBe(3);
    expect(body.hasOrgRelationship).toBe(false);
    expect(body.earnedCentsForPeriod).toBe(0);
    expect(mockGetEditorSelfPerformance).toHaveBeenCalledWith(
      "ed1",
      ["cA"],
      expect.objectContaining({ since: expect.any(Date) }),
    );
  });
});
