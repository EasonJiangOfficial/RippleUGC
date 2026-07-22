/**
 * Tests for PATCH/DELETE /api/org/member-statuses/[id].
 *
 * Contract:
 *  - guard errors propagate; NO queries run;
 *  - ownership FIRST: a cross-org (or unknown) id → 404 BEFORE any write
 *    (no IDOR oracle — the lookup is always {id, orgId: session org});
 *  - PATCH validates label/color/sortOrder like create → 400; empty body 400;
 *  - rename duplicate (case-insensitive, other rows only) → 409;
 *  - DELETE deletes the row and relies on the BrandMembership.statusId
 *    ON DELETE SET NULL FK to clear assignments — it never touches
 *    BrandMembership itself.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireOrgSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireOrgSession: (...args: unknown[]) => mockRequireOrgSession(...args),
}));

const mockPrisma = vi.hoisted(() => ({
  memberStatusDefinition: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
  brandMembership: {
    update: vi.fn(),
    updateMany: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { PATCH, DELETE } from "@/app/api/org/member-statuses/[id]/route";

const orgOk = {
  userId: "user-1",
  brandId: "org-A",
  teamRole: "MANAGER" as const,
  error: null,
};

function stubOrg() {
  mockRequireOrgSession.mockResolvedValue(orgOk);
}

function patchReq(body: unknown, query = "?orgKind=brand"): NextRequest {
  return new NextRequest(
    `http://localhost/api/org/member-statuses/s1${query}`,
    {
      method: "PATCH",
      body: typeof body === "string" ? body : JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    },
  );
}

function deleteReq(query = "?orgKind=brand"): NextRequest {
  return new NextRequest(
    `http://localhost/api/org/member-statuses/s1${query}`,
    { method: "DELETE" },
  );
}

const params = (id = "s1") => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.memberStatusDefinition.findFirst.mockResolvedValue({
    id: "s1",
    label: "Active",
  });
  mockPrisma.memberStatusDefinition.findMany.mockResolvedValue([]);
  mockPrisma.memberStatusDefinition.update.mockImplementation(
    (args: { data: Record<string, unknown> }) =>
      Promise.resolve({
        id: "s1",
        label: (args.data.label as string) ?? "Active",
        color: (args.data.color as string) ?? "#112233",
        sortOrder: (args.data.sortOrder as number) ?? 0,
      }),
  );
  mockPrisma.memberStatusDefinition.delete.mockResolvedValue({ id: "s1" });
});

describe("PATCH /api/org/member-statuses/[id]", () => {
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
      const res = await PATCH(patchReq({ label: "New" }, query), params());
      expect(res.status).toBe(400);
      expect(mockRequireOrgSession).not.toHaveBeenCalled();
      expect(mockPrisma.memberStatusDefinition.findFirst).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["brand", "BRAND"],
    ["community", "COMMUNITY"],
  ] as const)("resolves the explicit %s tenant", async (queryKind, sessionKind) => {
    stubOrg();
    const res = await PATCH(
      patchReq({ color: "#112233" }, `?orgKind=${queryKind}`),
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
    const res = await PATCH(patchReq({ label: "New" }), params());
    expect(res.status).toBe(401);
    expect(mockPrisma.memberStatusDefinition.findFirst).not.toHaveBeenCalled();
  });

  it("404s a cross-org id — the lookup is scoped to the SESSION org", async () => {
    stubOrg();
    // The org-scoped findFirst misses: the id belongs to another org.
    mockPrisma.memberStatusDefinition.findFirst.mockResolvedValue(null);

    const res = await PATCH(patchReq({ label: "Hijack" }), params("s-foreign"));
    expect(res.status).toBe(404);
    expect(mockPrisma.memberStatusDefinition.update).not.toHaveBeenCalled();

    const lookup = mockPrisma.memberStatusDefinition.findFirst.mock.calls[0][0];
    expect(lookup.where).toEqual({ id: "s-foreign", orgId: "org-A" });
  });

  it.each([
    ["empty label", { label: "  " }],
    ["label over 40 chars", { label: "x".repeat(41) }],
    ["bad color", { color: "red" }],
    ["negative sortOrder", { sortOrder: -1 }],
    ["non-integer sortOrder", { sortOrder: 1.5 }],
    ["empty body", {}],
  ])("rejects %s with 400", async (_name, body) => {
    stubOrg();
    const res = await PATCH(patchReq(body), params());
    expect(res.status).toBe(400);
    expect(mockPrisma.memberStatusDefinition.update).not.toHaveBeenCalled();
  });

  it("rejects a rename that case-insensitively collides with a sibling → 409", async () => {
    stubOrg();
    mockPrisma.memberStatusDefinition.findMany.mockResolvedValue([
      { label: "Paused" },
    ]);

    const res = await PATCH(patchReq({ label: "pAuSeD" }), params());
    expect(res.status).toBe(409);
    expect(mockPrisma.memberStatusDefinition.update).not.toHaveBeenCalled();

    // The sibling scan excludes the row being renamed (self-rename is legal).
    const scan = mockPrisma.memberStatusDefinition.findMany.mock.calls[0][0];
    expect(scan.where).toEqual({ orgId: "org-A", id: { not: "s1" } });
  });

  it("renames + recolors + reorders in one call", async () => {
    stubOrg();
    const res = await PATCH(
      patchReq({ label: " Renamed ", color: "#00FF00", sortOrder: 5 }),
      params(),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status.label).toBe("Renamed");

    const update = mockPrisma.memberStatusDefinition.update.mock.calls[0][0];
    expect(update.where).toEqual({ id: "s1" });
    expect(update.data).toEqual({
      label: "Renamed",
      color: "#00FF00",
      sortOrder: 5,
    });
  });
});

describe("DELETE /api/org/member-statuses/[id]", () => {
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
      const res = await DELETE(deleteReq(query), params());
      expect(res.status).toBe(400);
      expect(mockRequireOrgSession).not.toHaveBeenCalled();
      expect(mockPrisma.memberStatusDefinition.findFirst).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["brand", "BRAND"],
    ["community", "COMMUNITY"],
  ] as const)("resolves the explicit %s tenant", async (queryKind, sessionKind) => {
    stubOrg();
    const res = await DELETE(deleteReq(`?orgKind=${queryKind}`), params());
    expect(res.status).toBe(200);
    expect(mockRequireOrgSession).toHaveBeenCalledWith(sessionKind);
  });

  it("404s a cross-org id and deletes nothing", async () => {
    stubOrg();
    mockPrisma.memberStatusDefinition.findFirst.mockResolvedValue(null);

    const res = await DELETE(deleteReq(), params("s-foreign"));
    expect(res.status).toBe(404);
    expect(mockPrisma.memberStatusDefinition.delete).not.toHaveBeenCalled();
  });

  it("deletes an owned status and NEVER touches BrandMembership — the FK's SetNull clears assignments", async () => {
    stubOrg();
    const res = await DELETE(deleteReq(), params());
    expect(res.status).toBe(200);
    expect(mockPrisma.memberStatusDefinition.delete).toHaveBeenCalledWith({
      where: { id: "s1" },
    });
    // SetNull semantics live in the schema (BrandMembership.statusId
    // onDelete: SetNull) — the route must not hand-clear assignments.
    expect(mockPrisma.brandMembership.update).not.toHaveBeenCalled();
    expect(mockPrisma.brandMembership.updateMany).not.toHaveBeenCalled();
  });
});
