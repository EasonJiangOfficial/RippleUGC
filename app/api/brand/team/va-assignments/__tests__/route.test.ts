/**
 * Tests for /api/brand/team/va-assignments — org VA↔creator links.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    brandTeamMember: { findMany: vi.fn(), findFirst: vi.fn() },
    brandMembership: { findMany: vi.fn(), findFirst: vi.fn() },
    vaAssignment: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      count: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      delete: vi.fn(),
    },
    vaProfile: { findUnique: vi.fn() },
    $transaction: vi.fn(),
  },
  refuseHiddenNavFeature: vi.fn(),
}));

const requireTeamInviteManagerMock = vi.hoisted(() => vi.fn());

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/admin/effective-user", () => ({
  resolveEffectiveSession: async (session: unknown) => ({ session }),
}));
vi.mock("@/lib/team/invite-link-http", () => ({
  requireTeamInviteManager: (...a: unknown[]) =>
    requireTeamInviteManagerMock(...a),
}));
vi.mock("@/lib/org/nav-feature-guard", () => ({
  refuseHiddenNavFeature: (...a: unknown[]) => mocks.refuseHiddenNavFeature(...a),
}));

import { GET, POST } from "../route";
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
  // Discriminate on the SCOPE key, not on `where.role`: requireOrgSession's
  // membership query now carries `role: { in: ["OWNER","MANAGER"] }` (the C1
  // staff-seat allowlist), so a truthy `where.role` no longer identifies the
  // VA-roster query. The roster query is brand-scoped; the session query is
  // user-scoped.
  mocks.prisma.brandTeamMember.findMany.mockImplementation(
    (args: { where?: { brandId?: string; userId?: string } }) => {
      if (args?.where?.brandId) return Promise.resolve([]);
      return Promise.resolve([
        { brandId: BRAND_ID, role: "MANAGER", brand: { orgType: "BRAND" } },
      ]);
    },
  );
}

function postReq(body: unknown) {
  return new NextRequest("http://localhost/api/brand/team/va-assignments", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireTeamInviteManagerMock.mockResolvedValue(null);
  authedOwner();
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  mocks.prisma.brandMembership.findMany.mockResolvedValue([]);
  mocks.prisma.vaAssignment.findMany.mockResolvedValue([]);
  mocks.prisma.$transaction.mockImplementation(
    async (fn: (tx: unknown) => unknown) => fn(mocks.prisma),
  );
  mocks.prisma.brandTeamMember.findFirst.mockResolvedValue({ id: "seat-1" });
  mocks.prisma.brandMembership.findFirst.mockResolvedValue({ id: "mem-1" });
  mocks.prisma.vaAssignment.findUnique.mockResolvedValue(null);
  mocks.prisma.vaAssignment.count.mockResolvedValue(0);
  mocks.prisma.vaAssignment.create.mockResolvedValue({ id: "va-a-1" });
  mocks.prisma.vaProfile.findUnique.mockResolvedValue(null); // default cap 3
  mocks.refuseHiddenNavFeature.mockResolvedValue(null);
});

describe("GET /api/brand/team/va-assignments", () => {
  it("allows a MANAGER team member to load VA data", async () => {
    authedManager();
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      vas: [],
      creators: [],
      assignments: [],
    });
  });

  it("401s when unauthenticated", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(401);
  });
});

describe("POST /api/brand/team/va-assignments", () => {
  it("allows a MANAGER to assign when requireTeamInviteManager passes", async () => {
    authedManager();
    const res = await POST(
      postReq({ vaUserId: "va-1", creatorUserId: "cr-1" }),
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
      postReq({ vaUserId: "va-1", creatorUserId: "cr-1" }),
    );
    expect(res.status).toBe(403);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("409s at the DEFAULT cap of 3 (no profile row) without creating", async () => {
    mocks.prisma.vaAssignment.count.mockResolvedValue(3);
    const res = await POST(postReq({ vaUserId: "va-1", creatorUserId: "cr-1" }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("A VA can manage at most 3 creators");
    expect(mocks.prisma.vaAssignment.create).not.toHaveBeenCalled();
  });

  it("honors a RAISED per-VA cap (maxCreators=5): a 5th assignment is admitted", async () => {
    mocks.prisma.vaProfile.findUnique.mockResolvedValue({ maxCreators: 5 });
    mocks.prisma.vaAssignment.count.mockResolvedValue(4);
    const res = await POST(postReq({ vaUserId: "va-1", creatorUserId: "cr-1" }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.vaAssignment.create).toHaveBeenCalledWith({
      data: { vaUserId: "va-1", creatorUserId: "cr-1" },
    });
    // The cap was read from the VA's profile INSIDE the tx.
    expect(mocks.prisma.vaProfile.findUnique).toHaveBeenCalledWith({
      where: { vaUserId: "va-1" },
      select: { maxCreators: true },
    });
  });
});
