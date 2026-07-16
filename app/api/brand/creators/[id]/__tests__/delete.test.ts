/**
 * Integration tests for DELETE /api/brand/creators/[id] — remove a creator from
 * the brand roster. Mocks brand-auth, Prisma (org-type lookup), and the shared
 * remove-creator engine.
 *
 * Covers: auth propagation (401/403), COMMUNITY-org rejection, IDOR (non-member
 * → 404 via the engine's removed:false), self-removal guard, and success.
 *
 * NOTE: GET is covered by ./route.test.ts; the DELETE tests live here (a separate
 * file) so the DELETE-specific module mocks (brand-auth + remove-creator engine)
 * don't collide with GET's getServerSession/prisma mocks.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireBrandSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: (...args: unknown[]) => mockRequireBrandSession(...args),
}));

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockRemove = vi.hoisted(() => vi.fn());
vi.mock("@/lib/remove-creator", () => ({
  removeCreatorFromOrg: (...args: unknown[]) => mockRemove(...args),
}));

import { DELETE } from "@/app/api/brand/creators/[id]/route";
// The typed conflict lives in its OWN module (NOT mocked above), so `instanceof`
// holds identically in the route and here.
import { RemoveCreatorConflictError } from "@/lib/remove-creator-errors";

const req = () =>
  new NextRequest("http://localhost/api/brand/creators/creator-1", {
    method: "DELETE",
  });
const params = (id: string) => ({
  params: Promise.resolve({ id }),
});

const brandSession = {
  userId: "brand-1",
  brandId: "brand-1",
  teamRole: "OWNER" as const,
  error: null,
};

describe("DELETE /api/brand/creators/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireBrandSession.mockResolvedValue(brandSession);
    mockPrisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });
    mockRemove.mockResolvedValue({ removed: true, detachedAccounts: 1 });
  });

  it("removes a member: deletes membership + detaches accounts, returns 200", async () => {
    const res = await DELETE(req(), params("creator-1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ removed: true, detachedAccounts: 1 });

    // Keyed on the SESSION brandId + threads the remover userId (never a
    // request value — IDOR-safe).
    expect(mockRemove).toHaveBeenCalledWith("brand-1", "creator-1", "brand-1");
  });

  it("propagates the 401/403 from requireBrandSession (unauthorized)", async () => {
    const { NextResponse } = await import("next/server");
    mockRequireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await DELETE(req(), params("creator-1"));
    expect(res.status).toBe(401);
    expect(mockRemove).not.toHaveBeenCalled();
  });

  it("rejects a COMMUNITY org with 403 (must use the community route)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });
    const res = await DELETE(req(), params("creator-1"));
    expect(res.status).toBe(403);
    expect(mockRemove).not.toHaveBeenCalled();
  });

  it("IDOR: removing a creator who is NOT a member of this brand → 404", async () => {
    // The engine reports removed:false for a non-member (another org's creator).
    mockRemove.mockResolvedValue({ removed: false, detachedAccounts: 0 });
    const res = await DELETE(req(), params("other-orgs-creator"));
    expect(res.status).toBe(404);
    // Still scoped to the caller's own brandId — never touched another org.
    expect(mockRemove).toHaveBeenCalledWith("brand-1", "other-orgs-creator", "brand-1");
  });

  it("rejects removing the brand's own org/self id with 400", async () => {
    const res = await DELETE(req(), params("brand-1"));
    expect(res.status).toBe(400);
    expect(mockRemove).not.toHaveBeenCalled();
  });

  it("a team MANAGER may also remove a creator", async () => {
    mockRequireBrandSession.mockResolvedValue({
      userId: "manager-1",
      brandId: "brand-1",
      teamRole: "MANAGER" as const,
      error: null,
    });
    const res = await DELETE(req(), params("creator-1"));
    expect(res.status).toBe(200);
    expect(mockRemove).toHaveBeenCalledWith("brand-1", "creator-1", "manager-1");
  });

  it("idempotent: a second remove of an already-removed creator → 404", async () => {
    mockRemove.mockResolvedValue({ removed: false, detachedAccounts: 0 });
    const res = await DELETE(req(), params("creator-1"));
    expect(res.status).toBe(404);
  });

  it("(J10-2) maps the engine's RemoveCreatorConflictError (tx timeout) to a retryable 409, never a 500", async () => {
    mockRemove.mockRejectedValueOnce(
      new RemoveCreatorConflictError("brand-1", "creator-1"),
    );
    const res = await DELETE(req(), params("creator-1"));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/timed out/i);
  });

  it("(J10-2) a NON-conflict engine error still surfaces as a 500 via the boundary (the catch is scoped to the typed conflict, not a blanket 409)", async () => {
    mockRemove.mockRejectedValueOnce(new Error("db exploded"));
    const res = await DELETE(req(), params("creator-1"));
    expect(res.status).toBe(500);
  });
});
