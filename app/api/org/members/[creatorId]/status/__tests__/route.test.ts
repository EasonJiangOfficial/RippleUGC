/**
 * Tests for PATCH /api/org/members/[creatorId]/status (assign/clear a member's
 * status on the card).
 *
 * Contract (no IDOR):
 *  - guard errors propagate; NO queries run;
 *  - body must carry statusId (string | null) → 400 otherwise;
 *  - the membership lookup is ALWAYS (session org, path creatorId) → 404 when
 *    the member isn't on THIS org's roster;
 *  - a non-null statusId must belong to the SAME org → cross-org id 404s
 *    BEFORE any write;
 *  - statusId: null clears the assignment.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireOrgSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireOrgSession: (...args: unknown[]) => mockRequireOrgSession(...args),
}));

const mockPrisma = vi.hoisted(() => ({
  brandMembership: { findUnique: vi.fn(), update: vi.fn() },
  memberStatusDefinition: { findFirst: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { PATCH } from "@/app/api/org/members/[creatorId]/status/route";

function stubOrg() {
  mockRequireOrgSession.mockResolvedValue({
    userId: "user-1",
    brandId: "org-A",
    teamRole: "OWNER" as const,
    error: null,
  });
}

function req(body: unknown, query = "?orgKind=brand"): NextRequest {
  return new NextRequest(
    `http://localhost/api/org/members/creator-1/status${query}`,
    {
      method: "PATCH",
      body: typeof body === "string" ? body : JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    },
  );
}

const params = (creatorId = "creator-1") => ({
  params: Promise.resolve({ creatorId }),
});

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "mem-1" });
  mockPrisma.brandMembership.update.mockResolvedValue({ id: "mem-1" });
  mockPrisma.memberStatusDefinition.findFirst.mockResolvedValue({
    id: "s1",
    label: "Active",
    color: "#112233",
  });
});

describe("PATCH /api/org/members/[creatorId]/status", () => {
  it.each([
    "",
    "?orgKind=other",
    "?orgKind=brand&orgKind=brand",
    "?orgKind=community&orgKind=community",
    "?orgKind=brand&orgKind=community",
    "?orgKind=community&orgKind=brand",
  ])(
    "rejects a missing/invalid orgKind (%s) before auth or queries",
    async (query) => {
      const res = await PATCH(req({ statusId: "s1" }, query), params());
      expect(res.status).toBe(400);
      expect(mockRequireOrgSession).not.toHaveBeenCalled();
      expect(mockPrisma.brandMembership.findUnique).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["brand", "BRAND"],
    ["community", "COMMUNITY"],
  ] as const)("resolves the explicit %s tenant", async (queryKind, sessionKind) => {
    stubOrg();
    const res = await PATCH(
      req({ statusId: "s1" }, `?orgKind=${queryKind}`),
      params(),
    );
    expect(res.status).toBe(200);
    expect(mockRequireOrgSession).toHaveBeenCalledWith(sessionKind);
  });

  it("propagates the guard error and runs NO queries", async () => {
    mockRequireOrgSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "x" }, { status: 401 }),
    });
    const res = await PATCH(req({ statusId: "s1" }), params());
    expect(res.status).toBe(401);
    expect(mockPrisma.brandMembership.findUnique).not.toHaveBeenCalled();
  });

  it.each([
    ["a body without statusId", {}],
    ["a non-string statusId", { statusId: 42 }],
    ["invalid JSON", "{not json"],
  ])("rejects %s with 400", async (_name, body) => {
    stubOrg();
    const res = await PATCH(req(body), params());
    expect(res.status).toBe(400);
    expect(mockPrisma.brandMembership.update).not.toHaveBeenCalled();
  });

  it("404s when the creator is NOT on the session org's roster", async () => {
    stubOrg();
    mockPrisma.brandMembership.findUnique.mockResolvedValue(null);

    const res = await PATCH(req({ statusId: "s1" }), params("creator-of-org-B"));
    expect(res.status).toBe(404);
    expect(mockPrisma.brandMembership.update).not.toHaveBeenCalled();

    // The lookup key is (SESSION org, path creatorId) — never client-supplied.
    const lookup = mockPrisma.brandMembership.findUnique.mock.calls[0][0];
    expect(lookup.where).toEqual({
      brandId_creatorId: { brandId: "org-A", creatorId: "creator-of-org-B" },
    });
  });

  it("404s a CROSS-ORG statusId before any write (no IDOR)", async () => {
    stubOrg();
    // The org-scoped definition lookup misses: s-foreign belongs to org B.
    mockPrisma.memberStatusDefinition.findFirst.mockResolvedValue(null);

    const res = await PATCH(req({ statusId: "s-foreign" }), params());
    expect(res.status).toBe(404);
    expect(mockPrisma.brandMembership.update).not.toHaveBeenCalled();

    const lookup = mockPrisma.memberStatusDefinition.findFirst.mock.calls[0][0];
    expect(lookup.where).toEqual({ id: "s-foreign", orgId: "org-A" });
  });

  it("assigns an own-org status and returns it", async () => {
    stubOrg();
    const res = await PATCH(req({ statusId: "s1" }), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toEqual({ id: "s1", label: "Active", color: "#112233" });

    expect(mockPrisma.brandMembership.update).toHaveBeenCalledWith({
      where: { id: "mem-1" },
      data: { statusId: "s1" },
    });
  });

  it("clears the assignment with statusId: null (no definition lookup)", async () => {
    stubOrg();
    const res = await PATCH(req({ statusId: null }), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBeNull();

    expect(mockPrisma.memberStatusDefinition.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.brandMembership.update).toHaveBeenCalledWith({
      where: { id: "mem-1" },
      data: { statusId: null },
    });
  });
});
