/**
 * POST /api/org/preview-role — start "Preview as a team-member role".
 *
 * Security matrix: no-nesting (admin act-as / View-as), owner-only start,
 * live-seat binding (cross-org/unknown → 404, owner seat → 400), self-guard,
 * and the happy path (audit row created + cookie set). jose signs live with a
 * test NEXTAUTH_SECRET.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

process.env.NEXTAUTH_SECRET = "test-secret-for-preview-role-route";

const mockGuardAdmin = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardAdmin(),
}));

const mockRequireOrgSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireOrgSession: (kind?: unknown) => mockRequireOrgSession(kind),
}));

const mockPrisma = vi.hoisted(() => ({
  brandTeamMember: { findUnique: vi.fn() },
  previewRoleSession: { create: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { POST } from "@/app/api/org/preview-role/route";
import { NextRequest } from "next/server";
import { PREVIEW_ROLE_COOKIE, verifyPreviewRoleToken } from "@/lib/org/preview-role-cookie";

const ORG = "org-1";
const MEMBER = "member-1";

function post(opts: {
  orgKind?: string;
  body?: unknown;
  viewAsCookie?: boolean;
} = {}) {
  const kind = opts.orgKind === undefined ? "brand" : opts.orgKind;
  const qs = kind ? `?orgKind=${kind}` : "";
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.viewAsCookie) headers.cookie = "rc_impersonate=live";
  return POST(
    new NextRequest(`http://localhost/api/org/preview-role${qs}`, {
      method: "POST",
      headers,
      body: JSON.stringify(opts.body ?? { targetUserId: MEMBER }),
    }),
  );
}

function seedOwner() {
  mockRequireOrgSession.mockResolvedValue({
    userId: ORG,
    brandId: ORG,
    teamRole: "OWNER",
    error: null,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mockGuardAdmin.mockResolvedValue(null); // no admin act-as by default
  mockPrisma.brandTeamMember.findUnique.mockResolvedValue({ role: "VA" });
  mockPrisma.previewRoleSession.create.mockResolvedValue({ id: "prev-row-1" });
});

describe("POST /api/org/preview-role — no nesting", () => {
  it("403s under an admin 'Log in as' (guardAdminImpersonation)", async () => {
    const { NextResponse } = await import("next/server");
    mockGuardAdmin.mockResolvedValue(
      NextResponse.json({ error: "blocked" }, { status: 403 }),
    );
    const res = await post();
    expect(res.status).toBe(403);
    expect(mockRequireOrgSession).not.toHaveBeenCalled();
  });

  it("403s under a live 'View as' (rc_impersonate cookie present)", async () => {
    seedOwner();
    const res = await post({ viewAsCookie: true });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/View as/i);
    expect(mockRequireOrgSession).not.toHaveBeenCalled();
  });
});

describe("POST /api/org/preview-role — auth + validation", () => {
  it("400s when orgKind is missing", async () => {
    const res = await post({ orgKind: "" });
    expect(res.status).toBe(400);
  });

  it("propagates the requireOrgSession error (e.g. 401/403)", async () => {
    const { NextResponse } = await import("next/server");
    mockRequireOrgSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await post();
    expect(res.status).toBe(401);
  });

  it("OWNER-ONLY: a MANAGER is 403 (managers must not preview other staff)", async () => {
    mockRequireOrgSession.mockResolvedValue({
      userId: "coach",
      brandId: ORG,
      teamRole: "MANAGER",
      error: null,
    });
    const res = await post();
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("Owner access required");
    expect(mockPrisma.previewRoleSession.create).not.toHaveBeenCalled();
  });

  it("400s when targetUserId is missing", async () => {
    seedOwner();
    const res = await post({ body: {} });
    expect(res.status).toBe(400);
  });

  it("400s when the owner tries to preview their OWN seat", async () => {
    seedOwner();
    const res = await post({ body: { targetUserId: ORG } });
    expect(res.status).toBe(400);
    expect(mockPrisma.brandTeamMember.findUnique).not.toHaveBeenCalled();
  });

  it("404s a cross-org / unknown target (no IDOR oracle), seat looked up on THIS org", async () => {
    seedOwner();
    mockPrisma.brandTeamMember.findUnique.mockResolvedValue(null);
    const res = await post();
    expect(res.status).toBe(404);
    expect(mockPrisma.brandTeamMember.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { brandId_userId: { brandId: ORG, userId: MEMBER } },
      }),
    );
    expect(mockPrisma.previewRoleSession.create).not.toHaveBeenCalled();
  });

  it("400s when the target seat is the OWNER (never previewable)", async () => {
    seedOwner();
    mockPrisma.brandTeamMember.findUnique.mockResolvedValue({ role: "OWNER" });
    const res = await post();
    expect(res.status).toBe(400);
    expect(mockPrisma.previewRoleSession.create).not.toHaveBeenCalled();
  });
});

describe("POST /api/org/preview-role — happy path", () => {
  it("creates an audit row and sets a signed, httpOnly, org-bound cookie", async () => {
    seedOwner();
    mockPrisma.brandTeamMember.findUnique.mockResolvedValue({ role: "VA" });
    const res = await post();
    expect(res.status).toBe(200);
    const json = await res.json();
    // A VA works at /va — that IS the surface being previewed. Landing the
    // owner on the leader dashboard instead was the "view-as is inaccurate"
    // bug: it showed a capped MANAGER view of a page the VA never opens.
    expect(json).toMatchObject({ ok: true, redirect: "/va" });

    // Audit row written for the target seat on THIS org.
    expect(mockPrisma.previewRoleSession.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { orgId: ORG, targetUserId: MEMBER, role: "VA" },
      }),
    );

    // A signed cookie that decodes back to the bound claim.
    const setCookie = res.cookies.get(PREVIEW_ROLE_COOKIE);
    expect(setCookie).toBeTruthy();
    expect(setCookie!.httpOnly).toBe(true);
    const claim = await verifyPreviewRoleToken(setCookie!.value);
    expect(claim).toMatchObject({
      previewId: "prev-row-1",
      orgId: ORG,
      orgKind: "brand",
      role: "VA",
      targetUserId: MEMBER,
    });
  });

  it("uses the community dashboard redirect for a MANAGER of orgKind=community", async () => {
    // MANAGER is the one previewable seat with NO workspace of its own, so the
    // leader dashboard — where the teamRole cap is the thing being previewed —
    // stays its home.
    seedOwner();
    mockPrisma.brandTeamMember.findUnique.mockResolvedValue({ role: "MANAGER" });
    const res = await post({ orgKind: "community" });
    expect(res.status).toBe(200);
    expect((await res.json()).redirect).toBe("/community/dashboard");
  });

  it.each([
    ["EDITOR", "/editor"],
    ["HEAD_EDITOR", "/editor"],
    ["VA", "/va"],
  ])("lands a %s preview on that seat's OWN workspace (%s)", async (role, home) => {
    seedOwner();
    mockPrisma.brandTeamMember.findUnique.mockResolvedValue({ role });
    const res = await post({ orgKind: "community" });
    expect(res.status).toBe(200);
    // Even for a COMMUNITY org: a staff workspace is not org-kind specific.
    expect((await res.json()).redirect).toBe(home);
  });
});
