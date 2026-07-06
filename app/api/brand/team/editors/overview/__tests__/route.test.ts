import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireOrgManager = vi.hoisted(() => vi.fn());
const mockGetOrgEditorsOverview = vi.hoisted(() => vi.fn());

vi.mock("@/lib/community/auth", () => ({
  requireOrgManager: () => mockRequireOrgManager(),
}));

vi.mock("@/lib/editor/leader-overview", () => ({
  getOrgEditorsOverview: (...args: unknown[]) => mockGetOrgEditorsOverview(...args),
}));

import { GET } from "../route";

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireOrgManager.mockResolvedValue({
    orgId: "org1",
    error: null,
  });
  mockGetOrgEditorsOverview.mockResolvedValue([]);
});

describe("GET /api/brand/team/editors/overview", () => {
  it("returns editors for the org", async () => {
    mockGetOrgEditorsOverview.mockResolvedValue([
      { userId: "ed1", assignedStudents: 2, inEditingNow: 1 },
    ]);
    const res = await GET(new NextRequest("http://localhost/api/brand/team/editors/overview?period=30d"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.editors).toHaveLength(1);
    expect(mockGetOrgEditorsOverview).toHaveBeenCalledWith("org1", expect.any(Object));
  });

  it("propagates auth errors", async () => {
    mockRequireOrgManager.mockResolvedValue({
      orgId: null,
      error: new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
    });
    const res = await GET(new NextRequest("http://localhost/api/brand/team/editors/overview"));
    expect(res.status).toBe(403);
  });
});
