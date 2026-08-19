/**
 * Tests — /api/brand/team/invite-link (GET list / POST create / DELETE revoke).
 *
 * Uses the REAL requireTeamInviteManager + handlers (only requireBrandSession,
 * prisma, and the invite-link DB helpers are mocked) so the END-TO-END gate is
 * exercised: the session `teamRole` collapses VA/EDITOR → "MANAGER", so the
 * broad requireBrandSession would admit them — the raw-role re-read must still
 * 403 a VA/EDITOR who hits the route directly. This is the whole point of the
 * gate, so it is tested for real, not stubbed.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireBrandSession: vi.fn(),
  findFirst: vi.fn(),
  createOrRotateTeamInvite: vi.fn(),
  listTeamInvites: vi.fn(),
  revokeTeamInvite: vi.fn(),
  refuseHiddenNavFeature: vi.fn(),
}));

vi.mock("@/lib/brand-auth", () => ({ requireBrandSession: mocks.requireBrandSession }));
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

import { GET, POST, DELETE } from "@/app/api/brand/team/invite-link/route";
import { NextRequest } from "next/server";

const BRAND_ID = "brand-1";

function postReq(body: unknown) {
  return new NextRequest("http://localhost/api/brand/team/invite-link", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
function deleteReq(body: unknown) {
  return new NextRequest("http://localhost/api/brand/team/invite-link", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** requireBrandSession result for the org ACCOUNT owner. */
function orgAccount() {
  mocks.requireBrandSession.mockResolvedValue({
    userId: BRAND_ID,
    brandId: BRAND_ID,
    teamRole: "OWNER",
    error: null,
  });
}
/** A non-owner user whose session teamRole has collapsed to "MANAGER". */
function collapsedMember(userId: string, rawRole: string) {
  mocks.requireBrandSession.mockResolvedValue({
    userId,
    brandId: BRAND_ID,
    teamRole: "MANAGER", // collapsed — the bug this route defends against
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

describe("session-error propagation", () => {
  it("returns the requireBrandSession error verbatim (401)", async () => {
    mocks.requireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    expect((await GET()).status).toBe(401);
    expect((await POST(postReq({ role: "EDITOR" }))).status).toBe(401);
    expect(mocks.createOrRotateTeamInvite).not.toHaveBeenCalled();
  });
});

describe("raw-role gate (the collapse bypass is closed)", () => {
  it.each(["EDITOR", "VA"])(
    "403s a %s who reaches the route with a collapsed MANAGER session",
    async (rawRole) => {
      collapsedMember("staff-user", rawRole);
      expect((await GET()).status).toBe(403);
      expect((await POST(postReq({ role: "EDITOR" }))).status).toBe(403);
      expect((await DELETE(deleteReq({ id: "ti-1" }))).status).toBe(403);
      expect(mocks.createOrRotateTeamInvite).not.toHaveBeenCalled();
      expect(mocks.revokeTeamInvite).not.toHaveBeenCalled();
    },
  );

  it("403s a non-member entirely", async () => {
    collapsedMember("stranger", "");
    mocks.findFirst.mockResolvedValue(null);
    expect((await POST(postReq({ role: "EDITOR" }))).status).toBe(403);
  });

  it("admits a real MANAGER membership", async () => {
    collapsedMember("mgr-user", "MANAGER");
    const res = await POST(postReq({ role: "EDITOR" }));
    expect(res.status).toBe(200);
    expect(mocks.createOrRotateTeamInvite).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: BRAND_ID, role: "EDITOR", createdBy: "mgr-user" }),
    );
  });
});

describe("org account (owner) happy paths", () => {
  it("GET lists the org's links", async () => {
    mocks.listTeamInvites.mockResolvedValue([{ id: "ti-1", role: "EDITOR" }]);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(mocks.listTeamInvites).toHaveBeenCalledWith(BRAND_ID);
    expect((await res.json()).links).toHaveLength(1);
  });

  it("POST creates a link scoped to the resolved brandId (never client-supplied)", async () => {
    const res = await POST(postReq({ role: "MANAGER" }));
    expect(res.status).toBe(200);
    expect(mocks.createOrRotateTeamInvite).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: BRAND_ID, createdBy: BRAND_ID }),
    );
  });

  it("POST 400s a role:'OWNER' body (enum) even for the owner", async () => {
    const res = await POST(postReq({ role: "OWNER" }));
    expect(res.status).toBe(400);
    expect(mocks.createOrRotateTeamInvite).not.toHaveBeenCalled();
  });

  it("DELETE revokes org-scoped; a foreign id → 404", async () => {
    expect((await DELETE(deleteReq({ id: "ti-1" }))).status).toBe(200);
    mocks.revokeTeamInvite.mockResolvedValue(false);
    expect((await DELETE(deleteReq({ id: "foreign" }))).status).toBe(404);
    expect(mocks.revokeTeamInvite).toHaveBeenLastCalledWith(BRAND_ID, "foreign");
  });
});
