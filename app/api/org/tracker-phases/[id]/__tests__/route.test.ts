/**
 * Tests for PATCH/DELETE /api/org/tracker-phases/[id] (rename/reorder + delete
 * one org progress-tracker phase). Clones the member-statuses [id] contract —
 * phases carry label + sortOrder (no color).
 *
 * Contract:
 *  - reject a missing/invalid/duplicated orgKind BEFORE auth or queries (400);
 *  - guard errors propagate; NO queries run;
 *  - ownership FIRST: a cross-org (or unknown) id → 404 BEFORE any write
 *    (no IDOR oracle — the lookup is always {id, orgId: session org});
 *  - PATCH validates label/sortOrder like create → 400; empty body 400;
 *  - rename duplicate (case-insensitive, other rows only) → 409;
 *  - DELETE deletes the row and relies on the BrandMembership.trackerPhaseId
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
  trackerPhase: {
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

import { PATCH, DELETE } from "@/app/api/org/tracker-phases/[id]/route";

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
  return new NextRequest(`http://localhost/api/org/tracker-phases/p1${query}`, {
    method: "PATCH",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

function deleteReq(query = "?orgKind=brand"): NextRequest {
  return new NextRequest(`http://localhost/api/org/tracker-phases/p1${query}`, {
    method: "DELETE",
  });
}

const params = (id = "p1") => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.trackerPhase.findFirst.mockResolvedValue({ id: "p1", label: "Ramping" });
  mockPrisma.trackerPhase.findMany.mockResolvedValue([]);
  mockPrisma.trackerPhase.update.mockImplementation(
    (args: { data: Record<string, unknown> }) =>
      Promise.resolve({
        id: "p1",
        label: (args.data.label as string) ?? "Ramping",
        sortOrder: (args.data.sortOrder as number) ?? 0,
      }),
  );
  mockPrisma.trackerPhase.delete.mockResolvedValue({ id: "p1" });
});

describe("PATCH /api/org/tracker-phases/[id]", () => {
  it.each([
    "",
    "?orgKind=other",
    "?orgKind=brand&orgKind=brand",
    "?orgKind=brand&orgKind=community",
  ])(
    "rejects a missing/invalid orgKind (%s) before auth or queries",
    async (query) => {
      const res = await PATCH(patchReq({ label: "New" }, query), params());
      expect(res.status).toBe(400);
      expect(mockRequireOrgSession).not.toHaveBeenCalled();
      expect(mockPrisma.trackerPhase.findFirst).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["brand", "BRAND"],
    ["community", "COMMUNITY"],
  ] as const)("resolves the explicit %s tenant", async (queryKind, sessionKind) => {
    stubOrg();
    const res = await PATCH(
      patchReq({ sortOrder: 2 }, `?orgKind=${queryKind}`),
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
    expect(mockPrisma.trackerPhase.findFirst).not.toHaveBeenCalled();
  });

  it("404s a cross-org id — the lookup is scoped to the SESSION org", async () => {
    stubOrg();
    mockPrisma.trackerPhase.findFirst.mockResolvedValue(null);

    const res = await PATCH(patchReq({ label: "Hijack" }), params("p-foreign"));
    expect(res.status).toBe(404);
    expect(mockPrisma.trackerPhase.update).not.toHaveBeenCalled();

    const lookup = mockPrisma.trackerPhase.findFirst.mock.calls[0][0];
    expect(lookup.where).toEqual({ id: "p-foreign", orgId: "org-A" });
  });

  it.each([
    ["empty label", { label: "  " }],
    ["label over 40 chars", { label: "x".repeat(41) }],
    ["negative sortOrder", { sortOrder: -1 }],
    ["non-integer sortOrder", { sortOrder: 1.5 }],
    ["empty body", {}],
  ])("rejects %s with 400", async (_name, body) => {
    stubOrg();
    const res = await PATCH(patchReq(body), params());
    expect(res.status).toBe(400);
    expect(mockPrisma.trackerPhase.update).not.toHaveBeenCalled();
  });

  it("rejects a rename that case-insensitively collides with a sibling → 409", async () => {
    stubOrg();
    mockPrisma.trackerPhase.findMany.mockResolvedValue([{ label: "Scaling" }]);

    const res = await PATCH(patchReq({ label: "sCaLiNg" }), params());
    expect(res.status).toBe(409);
    expect(mockPrisma.trackerPhase.update).not.toHaveBeenCalled();

    const scan = mockPrisma.trackerPhase.findMany.mock.calls[0][0];
    expect(scan.where).toEqual({ orgId: "org-A", id: { not: "p1" } });
  });

  it("renames + reorders in one call", async () => {
    stubOrg();
    const res = await PATCH(patchReq({ label: " Renamed ", sortOrder: 5 }), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.phase.label).toBe("Renamed");

    const update = mockPrisma.trackerPhase.update.mock.calls[0][0];
    expect(update.where).toEqual({ id: "p1" });
    expect(update.data).toEqual({ label: "Renamed", sortOrder: 5 });
  });
});

describe("DELETE /api/org/tracker-phases/[id]", () => {
  it.each([
    "",
    "?orgKind=other",
    "?orgKind=brand&orgKind=brand",
    "?orgKind=brand&orgKind=community",
  ])(
    "rejects a missing/invalid orgKind (%s) before auth or queries",
    async (query) => {
      const res = await DELETE(deleteReq(query), params());
      expect(res.status).toBe(400);
      expect(mockRequireOrgSession).not.toHaveBeenCalled();
      expect(mockPrisma.trackerPhase.findFirst).not.toHaveBeenCalled();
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
    mockPrisma.trackerPhase.findFirst.mockResolvedValue(null);

    const res = await DELETE(deleteReq(), params("p-foreign"));
    expect(res.status).toBe(404);
    expect(mockPrisma.trackerPhase.delete).not.toHaveBeenCalled();
  });

  it("deletes an owned phase and NEVER touches BrandMembership — the FK's SetNull clears assignments", async () => {
    stubOrg();
    const res = await DELETE(deleteReq(), params());
    expect(res.status).toBe(200);
    expect(mockPrisma.trackerPhase.delete).toHaveBeenCalledWith({
      where: { id: "p1" },
    });
    expect(mockPrisma.brandMembership.update).not.toHaveBeenCalled();
    expect(mockPrisma.brandMembership.updateMany).not.toHaveBeenCalled();
  });
});
