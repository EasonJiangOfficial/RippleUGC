/**
 * Tests for /api/brand/team/editor-assignments — org editor↔student links.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: { brandTeamMember: { findMany: vi.fn() } },
  getOrgEditorData: vi.fn(),
  assignEditorToStudent: vi.fn(),
  unassignEditor: vi.fn(),
  refuseHiddenNavFeature: vi.fn(),
}));

const requireTeamInviteManagerMock = vi.hoisted(() => vi.fn());

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/admin/effective-user", () => ({
  resolveEffectiveSession: async (session: unknown) => ({ session }),
}));
vi.mock("@/lib/editor/assignments", () => ({
  getOrgEditorData: mocks.getOrgEditorData,
  assignEditorToStudent: mocks.assignEditorToStudent,
  unassignEditor: mocks.unassignEditor,
}));
vi.mock("@/lib/team/invite-link-http", () => ({
  requireTeamInviteManager: (...a: unknown[]) =>
    requireTeamInviteManagerMock(...a),
}));
vi.mock("@/lib/org/nav-feature-guard", () => ({
  refuseHiddenNavFeature: (...a: unknown[]) => mocks.refuseHiddenNavFeature(...a),
}));

import { GET, POST, DELETE } from "../route";
import { NextRequest } from "next/server";

const BRAND_ID = "brand-1";

function authedOwner() {
  mocks.getServerSession.mockResolvedValue({
    user: { id: BRAND_ID, role: "BRAND" },
  });
}

function authedManager() {
  mocks.getServerSession.mockResolvedValue({
    user: { id: "mgr-user", role: "CREATOR" },
  });
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
    { brandId: BRAND_ID, role: "MANAGER", brand: { orgType: "BRAND" } },
  ]);
}

function postReq(body: unknown) {
  return new NextRequest(
    "http://localhost/api/brand/team/editor-assignments",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

function deleteReq(body: unknown) {
  return new NextRequest(
    "http://localhost/api/brand/team/editor-assignments",
    {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  requireTeamInviteManagerMock.mockResolvedValue(null);
  authedOwner();
  mocks.getOrgEditorData.mockResolvedValue({
    editors: [],
    students: [],
    assignments: [],
  });
  mocks.assignEditorToStudent.mockResolvedValue({ status: "ok", id: "a-1" });
  mocks.refuseHiddenNavFeature.mockResolvedValue(null);
});

describe("GET /api/brand/team/editor-assignments", () => {
  it("allows a MANAGER team member to load editor data", async () => {
    authedManager();
    const res = await GET();
    expect(res.status).toBe(200);
    expect(mocks.getOrgEditorData).toHaveBeenCalledWith(BRAND_ID);
  });

  it("401s when unauthenticated", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(401);
  });
});

describe("POST /api/brand/team/editor-assignments", () => {
  it("allows a MANAGER to assign when requireTeamInviteManager passes", async () => {
    authedManager();
    const res = await POST(
      postReq({ editorUserId: "ed-1", creatorUserId: "cr-1" }),
    );
    expect(res.status).toBe(200);
    expect(requireTeamInviteManagerMock).toHaveBeenCalledWith(
      BRAND_ID,
      "mgr-user",
    );
  });

  it("403s when requireTeamInviteManager denies (e.g. VA staff)", async () => {
    authedManager();
    const { NextResponse } = await import("next/server");
    requireTeamInviteManagerMock.mockResolvedValue(
      NextResponse.json({ error: "denied" }, { status: 403 }),
    );
    const res = await POST(
      postReq({ editorUserId: "ed-1", creatorUserId: "cr-1" }),
    );
    expect(res.status).toBe(403);
    expect(mocks.assignEditorToStudent).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/brand/team/editor-assignments", () => {
  it("allows a MANAGER to unassign when requireTeamInviteManager passes", async () => {
    authedManager();
    const res = await DELETE(
      deleteReq({ editorUserId: "ed-1", creatorUserId: "cr-1" }),
    );
    expect(res.status).toBe(200);
    expect(mocks.unassignEditor).toHaveBeenCalledWith(
      BRAND_ID,
      "ed-1",
      "cr-1",
    );
  });
});
