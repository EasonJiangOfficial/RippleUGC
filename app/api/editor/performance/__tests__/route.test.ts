import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mockRequireEditor = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/auth", () => ({ requireEditor: () => mockRequireEditor() }));

const mockGetEditorSelfPerformance = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/analytics", () => ({
  getEditorSelfPerformance: (...args: unknown[]) => mockGetEditorSelfPerformance(...args),
}));

import { GET } from "../route";

beforeEach(() => {
  vi.clearAllMocks();
  mockGetEditorSelfPerformance.mockResolvedValue({
    videosEdited: 2,
    avgEditMs: 600_000,
    inProgress: 1,
    assignedStudents: 3,
  });
});

describe("GET /api/editor/performance", () => {
  it("passes guard error through without analytics read", async () => {
    mockRequireEditor.mockResolvedValue({
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await GET(new Request("http://localhost/api/editor/performance"));
    expect(res.status).toBe(401);
    expect(mockGetEditorSelfPerformance).not.toHaveBeenCalled();
  });

  it("scopes analytics to the acting editor + assigned students", async () => {
    mockRequireEditor.mockResolvedValue({
      userId: "ed1",
      creatorUserIds: ["cA", "cB"],
      error: null,
    });

    await GET(new Request("http://localhost/api/editor/performance?period=7d"));
    expect(mockGetEditorSelfPerformance).toHaveBeenCalledWith(
      "ed1",
      ["cA", "cB"],
      expect.objectContaining({ since: expect.any(Date) }),
    );
  });

  it("returns money-free performance payload", async () => {
    mockRequireEditor.mockResolvedValue({
      userId: "ed1",
      creatorUserIds: ["cA"],
      error: null,
    });

    const res = await GET(new Request("http://localhost/api/editor/performance"));
    const body = await res.json();
    expect(body.performance.videosEdited).toBe(2);
    expect(JSON.stringify(body).toLowerCase()).not.toMatch(/pay|earn|payout/);
  });
});
