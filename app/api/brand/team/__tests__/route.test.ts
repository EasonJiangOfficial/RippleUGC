/**
 * Tests for /api/brand/team (GET list + POST invite with coaching-account
 * auto-provisioning).
 *
 * Focus:
 *  - AUTH: 401 unauthenticated, 403 non-member, 403 MANAGER (owner-only POST)
 *  - input canonicalisation (trim + lowercase) before provisioning
 *  - orgKind derivation (BRAND vs COMMUNITY orgs share this route)
 *  - result mapping: added / already-member / conflict / invalid
 *  - the response NEVER carries a password, and email-delivery failures
 *    surface as a `warning` while still returning 200 (no rollback)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    user: { findUnique: vi.fn() },
    // Used by requireBrandSession to resolve a non-BRAND user's membership.
    $queryRaw: vi.fn(),
  },
  inviteTeamMember: vi.fn(),
  listTeam: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/team/provision", () => ({
  inviteTeamMember: mocks.inviteTeamMember,
}));
vi.mock("@/lib/team/manage", () => ({ listTeam: mocks.listTeam }));

import { GET, POST } from "@/app/api/brand/team/route";
import { NextRequest } from "next/server";

const BRAND_ID = "brand-1";

function postReq(body: unknown) {
  return new NextRequest("http://localhost/api/brand/team", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function authedOwner() {
  mocks.getServerSession.mockResolvedValue({
    user: { id: BRAND_ID, role: "BRAND" },
  });
}

function authedManager() {
  mocks.getServerSession.mockResolvedValue({
    user: { id: "mgr-user", role: "CREATOR" },
  });
  mocks.prisma.$queryRaw.mockResolvedValue([
    { brandId: BRAND_ID, role: "MANAGER" },
  ]);
}

function authedMembershipOwner() {
  mocks.getServerSession.mockResolvedValue({
    user: { id: "team-owner-user", role: "CREATOR" },
  });
  mocks.prisma.$queryRaw.mockResolvedValue([
    { brandId: BRAND_ID, role: "OWNER" },
  ]);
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
  authedOwner();
  mocks.prisma.user.findUnique.mockResolvedValue({
    brandName: "Acme",
    name: null,
    orgType: "BRAND",
  });
  mocks.inviteTeamMember.mockResolvedValue(addedResult());
});

describe("POST /api/brand/team — auth", () => {
  it("401s when unauthenticated", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const res = await POST(postReq({ email: "x@y.com" }));
    expect(res.status).toBe(401);
  });

  it("403s a user with no brand and no membership", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "rando", role: "CREATOR" },
    });
    mocks.prisma.$queryRaw.mockResolvedValue([]);
    const res = await POST(postReq({ email: "x@y.com" }));
    expect(res.status).toBe(403);
    expect(mocks.inviteTeamMember).not.toHaveBeenCalled();
  });

  it("403s a MANAGER team member (owner-only)", async () => {
    authedManager();
    const res = await POST(postReq({ email: "x@y.com" }));
    expect(res.status).toBe(403);
    expect(mocks.inviteTeamMember).not.toHaveBeenCalled();
  });

  it("admits a membership-row OWNER", async () => {
    authedMembershipOwner();
    const res = await POST(postReq({ email: "coach@example.com" }));
    expect(res.status).toBe(200);
    expect(mocks.inviteTeamMember).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: BRAND_ID,
        inviterUserId: "team-owner-user",
      }),
    );
  });
});

describe("POST /api/brand/team — validation + wiring", () => {
  it("400s an invalid email", async () => {
    const res = await POST(postReq({ email: "not-an-email" }));
    expect(res.status).toBe(400);
  });

  it("canonicalises the email (trim + lowercase) before provisioning", async () => {
    await POST(postReq({ email: "  Coach@Example.COM " }));
    expect(mocks.inviteTeamMember).toHaveBeenCalledWith(
      expect.objectContaining({ email: "coach@example.com" }),
    );
  });

  it("passes brand naming and BRAND orgKind for a standard brand org", async () => {
    await POST(postReq({ email: "coach@example.com" }));
    expect(mocks.inviteTeamMember).toHaveBeenCalledWith(
      expect.objectContaining({ orgName: "Acme", orgKind: "BRAND" }),
    );
  });

  it("passes COMMUNITY orgKind when the org is a community", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      brandName: "Creators Club",
      name: null,
      orgType: "COMMUNITY",
    });
    await POST(postReq({ email: "coach@example.com" }));
    expect(mocks.inviteTeamMember).toHaveBeenCalledWith(
      expect.objectContaining({ orgName: "Creators Club", orgKind: "COMMUNITY" }),
    );
  });
});

describe("POST /api/brand/team — result mapping", () => {
  it("returns the member summary on success — WITHOUT any password", async () => {
    const res = await POST(postReq({ email: "coach@example.com" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      id: "m-1",
      email: "coach@example.com",
      role: "MANAGER",
      accountCreated: true,
      emailDelivered: true,
    });
    expect(JSON.stringify(body).toLowerCase()).not.toContain("password");
    expect(body.warning).toBeUndefined();
  });

  it("surfaces an email-delivery failure as a warning but still 200s (no rollback)", async () => {
    mocks.inviteTeamMember.mockResolvedValue(
      addedResult({ emailDelivered: false }),
    );
    const res = await POST(postReq({ email: "coach@example.com" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.emailDelivered).toBe(false);
    expect(body.warning).toMatch(/credentials email could not be delivered/i);
    expect(body.warning).toMatch(/forgot password/i);
  });

  it("uses the lighter warning for a failed notification email", async () => {
    mocks.inviteTeamMember.mockResolvedValue(
      addedResult({
        accountCreated: false,
        emailDelivered: false,
        emailKind: "notification",
      }),
    );
    const res = await POST(postReq({ email: "coach@example.com" }));
    const body = await res.json();
    expect(body.warning).toMatch(/notification email could not be delivered/i);
    expect(body.warning).not.toMatch(/credentials/i);
  });

  it("409s an idempotent re-invite (already a member)", async () => {
    mocks.inviteTeamMember.mockResolvedValue({
      status: "already-member",
      memberId: "m-1",
    });
    const res = await POST(postReq({ email: "coach@example.com" }));
    expect(res.status).toBe(409);
  });

  it("409s a provisioning race (conflict)", async () => {
    mocks.inviteTeamMember.mockResolvedValue({ status: "conflict" });
    const res = await POST(postReq({ email: "coach@example.com" }));
    expect(res.status).toBe(409);
  });

  it("400s a self-invite", async () => {
    mocks.inviteTeamMember.mockResolvedValue({
      status: "invalid",
      reason: "self",
    });
    const res = await POST(postReq({ email: "owner@example.com" }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/yourself/i);
  });
});

describe("GET /api/brand/team", () => {
  it("lists the team for any member (owner or manager)", async () => {
    authedManager();
    mocks.listTeam.mockResolvedValue([
      { id: BRAND_ID, role: "OWNER", isOwner: true },
    ]);
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.brandId).toBe(BRAND_ID);
    expect(mocks.listTeam).toHaveBeenCalledWith(BRAND_ID);
  });

  it("401s unauthenticated", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(401);
  });
});
