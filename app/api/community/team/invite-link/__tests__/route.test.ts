/**
 * Tests — /api/community/team/invite-link. The community sibling of the brand
 * invite-link route: identical shared handlers + REAL raw-role gate, differing
 * only in requireCommunityLeader auth. Confirms the VA/EDITOR collapse bypass
 * is closed on the community surface too.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireCommunityLeader: vi.fn(),
  findFirst: vi.fn(),
  createOrRotateTeamInvite: vi.fn(),
  listTeamInvites: vi.fn(),
  revokeTeamInvite: vi.fn(),
  refuseHiddenNavFeature: vi.fn(),
}));

vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: mocks.requireCommunityLeader,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { brandTeamMember: { findFirst: mocks.findFirst } },
}));
vi.mock("@/lib/team/invite-link", () => ({
  createOrRotateTeamInvite: mocks.createOrRotateTeamInvite,
  listTeamInvites: mocks.listTeamInvites,
  revokeTeamInvite: mocks.revokeTeamInvite,
}));
vi.mock("@/lib/org/nav-feature-guard", () => ({
  refuseHiddenNavFeature: (...a: unknown[]) => mocks.refuseHiddenNavFeature(...a),
}));

import { GET, POST, DELETE } from "@/app/api/community/team/invite-link/route";
import { NextRequest } from "next/server";

const COMMUNITY_ID = "community-1";

function postReq(body: unknown) {
  return new NextRequest("http://localhost/api/community/team/invite-link", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
function deleteReq(body: unknown) {
  return new NextRequest("http://localhost/api/community/team/invite-link", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function orgAccount() {
  mocks.requireCommunityLeader.mockResolvedValue({
    userId: COMMUNITY_ID,
    communityId: COMMUNITY_ID,
    communityName: "Creators Club",
    teamRole: "OWNER",
    error: null,
  });
}
function collapsedLeader(userId: string, rawRole: string) {
  mocks.requireCommunityLeader.mockResolvedValue({
    userId,
    communityId: COMMUNITY_ID,
    communityName: "Creators Club",
    teamRole: "MANAGER", // collapsed
    error: null,
  });
  mocks.findFirst.mockResolvedValue({ role: rawRole });
}

beforeEach(() => {
  vi.clearAllMocks();
  orgAccount();
  mocks.createOrRotateTeamInvite.mockResolvedValue({ id: "ti-1", token: "tok" });
  mocks.listTeamInvites.mockResolvedValue([]);
  mocks.revokeTeamInvite.mockResolvedValue(true);
  mocks.refuseHiddenNavFeature.mockResolvedValue(null);
});

describe("community invite-link auth", () => {
  it("propagates the leader-guard error (403)", async () => {
    mocks.requireCommunityLeader.mockResolvedValue({
      userId: null,
      communityId: null,
      communityName: null,
      teamRole: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    expect((await POST(postReq({ role: "EDITOR" }), undefined)).status).toBe(403);
    expect(mocks.createOrRotateTeamInvite).not.toHaveBeenCalled();
  });

  it.each(["EDITOR", "VA"])("403s a %s leader (collapse bypass closed)", async (rawRole) => {
    collapsedLeader("staff", rawRole);
    expect((await GET()).status).toBe(403);
    expect((await POST(postReq({ role: "EDITOR" }), undefined)).status).toBe(403);
    expect((await DELETE(deleteReq({ id: "ti-1" }), undefined)).status).toBe(403);
  });

  it("admits a real MANAGER leader and scopes to the resolved communityId", async () => {
    collapsedLeader("mgr", "MANAGER");
    const res = await POST(postReq({ role: "VA" }), undefined);
    expect(res.status).toBe(200);
    expect(mocks.createOrRotateTeamInvite).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: COMMUNITY_ID, role: "VA", createdBy: "mgr" }),
    );
  });

  it("owner account can list/create/revoke; role:'OWNER' body still 400s", async () => {
    expect((await GET()).status).toBe(200);
    expect((await POST(postReq({ role: "OWNER" }), undefined)).status).toBe(400);
    expect((await DELETE(deleteReq({ id: "ti-1" }), undefined)).status).toBe(200);
    expect(mocks.revokeTeamInvite).toHaveBeenCalledWith(COMMUNITY_ID, "ti-1");
  });
});
