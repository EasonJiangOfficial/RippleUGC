/**
 * Tests for /api/community/team (+ /api/community/team/[id]) — the
 * community-flavored staff surface (coaching accounts), mirroring
 * /api/brand/team.
 *
 * Focus: requireCommunityLeader gating (error propagation, OWNER-only
 * mutations), COMMUNITY orgKind/naming wiring into the shared provisioning
 * core, result mapping parity (no password in responses, email-failure
 * warning), and the [id] role-change/removal shims.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireCommunityLeader: vi.fn(),
  inviteTeamMember: vi.fn(),
  listTeam: vi.fn(),
  changeTeamRole: vi.fn(),
  removeTeamMember: vi.fn(),
  setTeamMemberAlertEmailPref: vi.fn(),
  resolveViewerMembershipRole: vi.fn(),
  refuseHiddenStaffNav: vi.fn(),
  refuseHiddenNavFeature: vi.fn(),
}));

vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: mocks.requireCommunityLeader,
}));
vi.mock("@/lib/org/staff-nav-access", () => ({
  refuseHiddenStaffNav: (...a: unknown[]) => mocks.refuseHiddenStaffNav(...a),
}));
vi.mock("@/lib/org/nav-feature-guard", () => ({
  refuseHiddenNavFeature: (...a: unknown[]) => mocks.refuseHiddenNavFeature(...a),
}));
vi.mock("@/lib/team/provision", () => ({
  inviteTeamMember: mocks.inviteTeamMember,
}));

const requireTeamInviteManagerMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/team/invite-link-http", () => ({
  requireTeamInviteManager: (...a: unknown[]) => requireTeamInviteManagerMock(...a),
}));

vi.mock("@/lib/team/manage", () => ({
  listTeam: mocks.listTeam,
  changeTeamRole: mocks.changeTeamRole,
  removeTeamMember: mocks.removeTeamMember,
  setTeamMemberAlertEmailPref: mocks.setTeamMemberAlertEmailPref,
  resolveViewerMembershipRole: mocks.resolveViewerMembershipRole,
}));

import { GET, POST } from "@/app/api/community/team/route";
import {
  PATCH,
  DELETE,
} from "@/app/api/community/team/[id]/route";
import { NextRequest } from "next/server";

const COMMUNITY_ID = "community-1";

function leader(teamRole: "OWNER" | "MANAGER" = "OWNER") {
  mocks.requireCommunityLeader.mockResolvedValue({
    userId: "leader-1",
    communityId: COMMUNITY_ID,
    communityName: "Creators Club",
    teamRole,
    error: null,
  });
}

function leaderError(status: number) {
  mocks.requireCommunityLeader.mockResolvedValue({
    userId: null,
    communityId: null,
    communityName: null,
    teamRole: null,
    error: NextResponse.json({ error: "denied" }, { status }),
  });
}

function postReq(body: unknown) {
  return new NextRequest("http://localhost/api/community/team", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function params(id = "m-1") {
  return { params: Promise.resolve({ id }) };
}

function patchReq(body: unknown, id = "m-1") {
  return new NextRequest(`http://localhost/api/community/team/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function deleteReq(id = "m-1") {
  return new NextRequest(`http://localhost/api/community/team/${id}`, {
    method: "DELETE",
  });
}

function addedResult(overrides: Record<string, unknown> = {}) {
  return {
    status: "added",
    member: {
      id: "m-1",
      userId: "u-1",
      name: "Coach",
      email: "coach@example.com",
      image: null,
      role: "MANAGER",
    },
    accountCreated: true,
    emailDelivered: true,
    emailKind: "credentials",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  requireTeamInviteManagerMock.mockResolvedValue(null);
  leader();
  mocks.inviteTeamMember.mockResolvedValue(addedResult());
  mocks.resolveViewerMembershipRole.mockResolvedValue("OWNER");
  mocks.refuseHiddenStaffNav.mockResolvedValue(null);
  mocks.refuseHiddenNavFeature.mockResolvedValue(null);
});

describe("POST /api/community/team", () => {
  it("propagates the leader-guard error (401/403)", async () => {
    leaderError(403);
    const res = await POST(postReq({ email: "x@y.com" }));
    expect(res.status).toBe(403);
    expect(mocks.inviteTeamMember).not.toHaveBeenCalled();
  });

  it("allows a MANAGER leader to invite (owner-or-manager gate)", async () => {
    leader("MANAGER");
    const res = await POST(postReq({ email: "coach@example.com" }));
    expect(res.status).toBe(200);
    expect(mocks.inviteTeamMember).toHaveBeenCalled();
  });

  it("provisions with COMMUNITY naming and the resolved community id", async () => {
    const res = await POST(postReq({ email: "  Coach@Example.COM " }));
    expect(res.status).toBe(200);
    expect(mocks.inviteTeamMember).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: COMMUNITY_ID,
        orgName: "Creators Club",
        orgKind: "COMMUNITY",
        inviterUserId: "leader-1",
        email: "coach@example.com",
      }),
    );
  });

  it("falls back to a generic org name when the community has none", async () => {
    mocks.requireCommunityLeader.mockResolvedValue({
      userId: "leader-1",
      communityId: COMMUNITY_ID,
      communityName: null,
      teamRole: "OWNER",
      error: null,
    });
    await POST(postReq({ email: "coach@example.com" }));
    expect(mocks.inviteTeamMember).toHaveBeenCalledWith(
      expect.objectContaining({ orgName: "Your community" }),
    );
  });

  it("never returns a password and surfaces email failures as a GENERIC warning", async () => {
    mocks.inviteTeamMember.mockResolvedValue(
      addedResult({ emailDelivered: false }),
    );
    const res = await POST(postReq({ email: "coach@example.com" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.warning).toMatch(/email could not be delivered/i);
    // Generic on purpose — no "credentials"/"notification" wording and no
    // accountCreated field, or the inviter learns whether the email already
    // had an account (registered-email enumeration — Codex).
    expect(body.warning).not.toMatch(/credentials/i);
    expect(body).not.toHaveProperty("accountCreated");
    // The advisory copy mentions the word "password" — assert on the DATA
    // fields only: nothing in the payload may carry the actual credential.
    const { warning: _warning, ...data } = body;
    expect(JSON.stringify(data).toLowerCase()).not.toContain("password");
  });

  it("409s an idempotent re-invite", async () => {
    mocks.inviteTeamMember.mockResolvedValue({
      status: "already-member",
      memberId: "m-1",
    });
    const res = await POST(postReq({ email: "coach@example.com" }));
    expect(res.status).toBe(409);
  });

  it("400s inviting the community org account itself with community copy", async () => {
    mocks.inviteTeamMember.mockResolvedValue({
      status: "invalid",
      reason: "org-owner",
    });
    const res = await POST(postReq({ email: "org@example.com" }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/community owner/i);
  });

  it("400s an invalid email before touching provisioning", async () => {
    const res = await POST(postReq({ email: "nope" }));
    expect(res.status).toBe(400);
    expect(mocks.inviteTeamMember).not.toHaveBeenCalled();
  });
});

describe("GET /api/community/team", () => {
  it("lists the leadership team with the viewer's role", async () => {
    leader("MANAGER");
    mocks.listTeam.mockResolvedValue([
      { id: COMMUNITY_ID, role: "OWNER", isOwner: true },
    ]);
    mocks.resolveViewerMembershipRole.mockResolvedValue("MANAGER");
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.communityId).toBe(COMMUNITY_ID);
    expect(body.viewerRole).toBe("MANAGER");
    expect(body.viewerMembershipRole).toBe("MANAGER");
    expect(mocks.listTeam).toHaveBeenCalledWith(COMMUNITY_ID);
    expect(mocks.resolveViewerMembershipRole).toHaveBeenCalledWith(
      COMMUNITY_ID,
      "leader-1",
    );
  });

  it("propagates the leader-guard error", async () => {
    leaderError(401);
    const res = await GET();
    expect(res.status).toBe(401);
  });
});

describe("PATCH /api/community/team/[id]", () => {
  it("403s a MANAGER leader", async () => {
    leader("MANAGER");
    const res = await PATCH(patchReq({ role: "OWNER" }), params());
    expect(res.status).toBe(403);
    expect(mocks.changeTeamRole).not.toHaveBeenCalled();
  });

  it("404s a membership outside this community", async () => {
    mocks.changeTeamRole.mockResolvedValue({ status: "not-found" });
    const res = await PATCH(patchReq({ role: "MANAGER" }), params("m-foreign"));
    expect(res.status).toBe(404);
    expect(mocks.changeTeamRole).toHaveBeenCalledWith(
      COMMUNITY_ID,
      "m-foreign",
      "MANAGER",
    );
  });

  it("returns the updated member on success", async () => {
    mocks.changeTeamRole.mockResolvedValue({
      status: "updated",
      member: { id: "m-1", userId: "u-1", role: "OWNER" },
    });
    const res = await PATCH(patchReq({ role: "OWNER" }), params());
    expect(res.status).toBe(200);
    expect((await res.json()).role).toBe("OWNER");
  });

  it("400s an invalid role", async () => {
    const res = await PATCH(patchReq({ role: "SUPREME" }), params());
    expect(res.status).toBe(400);
  });

  it("400s an empty body (no fields to update)", async () => {
    const res = await PATCH(patchReq({}), params());
    expect(res.status).toBe(400);
    expect(mocks.changeTeamRole).not.toHaveBeenCalled();
    expect(mocks.setTeamMemberAlertEmailPref).not.toHaveBeenCalled();
  });

  it("lets a MANAGER leader flip their OWN creator-alert toggle (role change stays owner-only)", async () => {
    leader("MANAGER");
    mocks.setTeamMemberAlertEmailPref.mockResolvedValue({
      status: "updated",
      member: { id: "m-1", userId: "u-1", emailOnCreatorAlerts: false },
    });
    const res = await PATCH(
      patchReq({ emailOnCreatorAlerts: false }),
      params(),
    );
    expect(res.status).toBe(200);
    expect(mocks.setTeamMemberAlertEmailPref).toHaveBeenCalledWith(
      COMMUNITY_ID,
      "m-1",
      "leader-1",
      false,
    );
    expect((await res.json()).emailOnCreatorAlerts).toBe(false);
  });

  it("maps the helper's `forbidden` (non-manager staff flipping someone else) to 403", async () => {
    leader("MANAGER");
    mocks.setTeamMemberAlertEmailPref.mockResolvedValue({
      status: "forbidden",
    });
    const res = await PATCH(
      patchReq({ emailOnCreatorAlerts: true }),
      params("m-other"),
    );
    expect(res.status).toBe(403);
  });

  it("lets a MANAGER leader flip someone else's creator-alert toggle", async () => {
    leader("MANAGER");
    mocks.setTeamMemberAlertEmailPref.mockResolvedValue({
      status: "updated",
      member: { id: "m-other", userId: "u-2", emailOnCreatorAlerts: true },
    });
    const res = await PATCH(
      patchReq({ emailOnCreatorAlerts: true }),
      params("m-other"),
    );
    expect(res.status).toBe(200);
    expect(mocks.setTeamMemberAlertEmailPref).toHaveBeenCalledWith(
      COMMUNITY_ID,
      "m-other",
      "leader-1",
      true,
    );
  });

  it("403s a MANAGER bundling a role change with a pref flip, before any helper runs", async () => {
    leader("MANAGER");
    const res = await PATCH(
      patchReq({ role: "OWNER", emailOnCreatorAlerts: false }),
      params(),
    );
    expect(res.status).toBe(403);
    expect(mocks.changeTeamRole).not.toHaveBeenCalled();
    expect(mocks.setTeamMemberAlertEmailPref).not.toHaveBeenCalled();
  });

  it("lets the OWNER flip any member's toggle", async () => {
    mocks.setTeamMemberAlertEmailPref.mockResolvedValue({
      status: "updated",
      member: { id: "m-1", userId: "u-1", emailOnCreatorAlerts: true },
    });
    const res = await PATCH(patchReq({ emailOnCreatorAlerts: true }), params());
    expect(res.status).toBe(200);
    expect(mocks.setTeamMemberAlertEmailPref).toHaveBeenCalledWith(
      COMMUNITY_ID,
      "m-1",
      "leader-1",
      true,
    );
  });
});

describe("DELETE /api/community/team/[id]", () => {
  it("403s a MANAGER leader", async () => {
    leader("MANAGER");
    const res = await DELETE(deleteReq(), params());
    expect(res.status).toBe(403);
    expect(mocks.removeTeamMember).not.toHaveBeenCalled();
  });

  it("400s removing yourself", async () => {
    mocks.removeTeamMember.mockResolvedValue({ status: "self" });
    const res = await DELETE(deleteReq(), params());
    expect(res.status).toBe(400);
  });

  it("404s an unknown / foreign membership", async () => {
    mocks.removeTeamMember.mockResolvedValue({ status: "not-found" });
    const res = await DELETE(deleteReq(), params());
    expect(res.status).toBe(404);
  });

  it("removes a member on success", async () => {
    mocks.removeTeamMember.mockResolvedValue({ status: "removed" });
    const res = await DELETE(deleteReq(), params("m-2"));
    expect(res.status).toBe(200);
    expect((await res.json()).success).toBe(true);
    expect(mocks.removeTeamMember).toHaveBeenCalledWith(
      COMMUNITY_ID,
      "m-2",
      "leader-1",
    );
  });
});

describe("GET /api/community/team — Team members toggle", () => {
  it("404s when the Team nav item is hidden for this staff viewer", async () => {
    mocks.refuseHiddenStaffNav.mockResolvedValue(
      NextResponse.json({ error: "team_hidden" }, { status: 404 }),
    );
    const res = await GET();
    expect(res.status).toBe(404);
    expect(mocks.listTeam).not.toHaveBeenCalled();
  });

  it("lists the team when the toggle is on", async () => {
    mocks.listTeam.mockResolvedValue([]);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(mocks.refuseHiddenStaffNav).toHaveBeenCalledWith(
      COMMUNITY_ID,
      "leader-1",
      "team",
    );
  });
});
