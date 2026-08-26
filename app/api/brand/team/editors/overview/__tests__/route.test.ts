import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireOrgManager = vi.hoisted(() => vi.fn());
const mockGetOrgEditorsOverview = vi.hoisted(() => vi.fn());
const mockRefuseHiddenStaffNav = vi.hoisted(() => vi.fn());
const mockRefuseHiddenNavFeature = vi.hoisted(() => vi.fn());

vi.mock("@/lib/community/auth", () => ({
  requireOrgManager: () => mockRequireOrgManager(),
}));

vi.mock("@/lib/editor/leader-overview", () => ({
  getOrgEditorsOverview: (...args: unknown[]) => mockGetOrgEditorsOverview(...args),
}));

vi.mock("@/lib/org/staff-nav-access", () => ({
  refuseHiddenStaffNav: (...args: unknown[]) => mockRefuseHiddenStaffNav(...args),
}));

vi.mock("@/lib/org/nav-feature-guard", () => ({
  refuseHiddenNavFeature: (...args: unknown[]) => mockRefuseHiddenNavFeature(...args),
}));

import { GET } from "../route";
import { NextResponse } from "next/server";

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireOrgManager.mockResolvedValue({
    orgId: "org1",
    userId: "org1",
    error: null,
  });
  mockRefuseHiddenStaffNav.mockResolvedValue(null);
  mockRefuseHiddenNavFeature.mockResolvedValue(null);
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

  it("404s when the Editors nav item is hidden for this staff viewer", async () => {
    mockRefuseHiddenStaffNav.mockResolvedValue(
      NextResponse.json({ error: "editors_hidden" }, { status: 404 }),
    );
    const res = await GET(
      new NextRequest("http://localhost/api/brand/team/editors/overview"),
    );
    expect(res.status).toBe(404);
    expect(mockGetOrgEditorsOverview).not.toHaveBeenCalled();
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
