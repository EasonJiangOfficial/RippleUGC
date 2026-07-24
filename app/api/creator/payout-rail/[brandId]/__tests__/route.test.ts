/**
 * Integration tests for /api/creator/payout-rail/[brandId] (GET + PATCH) —
 * the creator-scoped write path for BrandMembership.payoutRailOverride.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.hoisted(() => vi.fn());

const mockPrisma = vi.hoisted(() => ({
  brandMembership: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
}));

const mockGuardImpersonation = vi.hoisted(() =>
  vi.fn<() => Promise<Response | null>>(async () => null),
);

vi.mock("@/lib/session", () => ({
  requireSession: (...args: unknown[]) => mockRequireSession(...args),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardImpersonation(),
}));

import { GET, PATCH } from "@/app/api/creator/payout-rail/[brandId]/route";

function getReq(): NextRequest {
  return new NextRequest("http://localhost/api/creator/payout-rail/brand-A", {
    method: "GET",
  });
}
function patchReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/creator/payout-rail/brand-A", {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}
function ctx(brandId = "brand-A") {
  return { params: Promise.resolve({ brandId }) };
}
function unauth() {
  mockRequireSession.mockResolvedValue({
    userId: null,
    error: new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
    }),
  });
}
function auth(userId = "creator-1") {
  mockRequireSession.mockResolvedValue({ userId, error: null });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGuardImpersonation.mockResolvedValue(null);
});

describe("GET /api/creator/payout-rail/[brandId]", () => {
  it("returns 401 when unauthenticated", async () => {
    unauth();
    const res = await GET(getReq(), ctx());
    expect(res.status).toBe(401);
  });

  it("S1: an admin acting-AS a creator is 403'd before any read", async () => {
    auth();
    mockGuardImpersonation.mockResolvedValue(
      new Response(JSON.stringify({ error: "impersonation" }), { status: 403 }),
    );
    const res = await GET(getReq(), ctx());
    expect(res.status).toBe(403);
    expect(mockPrisma.brandMembership.findUnique).not.toHaveBeenCalled();
  });

  it("404s for a foreign/unknown brand — same shape either way", async () => {
    auth();
    mockPrisma.brandMembership.findUnique.mockResolvedValue(null);
    const res = await GET(getReq(), ctx());
    expect(res.status).toBe(404);
  });

  it("returns the creator's own rail for this brand", async () => {
    auth("creator-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue({
      payoutRailOverride: "WISE",
    });
    const res = await GET(getReq(), ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ brandId: "brand-A", rail: "WISE" });
    expect(mockPrisma.brandMembership.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          brandId_creatorId: { brandId: "brand-A", creatorId: "creator-1" },
        },
      }),
    );
  });

  it("returns rail:null when the creator has no override set", async () => {
    auth();
    mockPrisma.brandMembership.findUnique.mockResolvedValue({
      payoutRailOverride: null,
    });
    const res = await GET(getReq(), ctx());
    const body = await res.json();
    expect(body.rail).toBeNull();
  });
});

describe("PATCH /api/creator/payout-rail/[brandId]", () => {
  it("returns 401 when unauthenticated", async () => {
    unauth();
    const res = await PATCH(patchReq({ rail: "WISE" }), ctx());
    expect(res.status).toBe(401);
  });

  it("S1: an admin acting-AS a creator is 403'd BEFORE any write", async () => {
    auth();
    mockGuardImpersonation.mockResolvedValue(
      new Response(JSON.stringify({ error: "impersonation" }), { status: 403 }),
    );
    const res = await PATCH(patchReq({ rail: "WISE" }), ctx());
    expect(res.status).toBe(403);
    expect(mockPrisma.brandMembership.update).not.toHaveBeenCalled();
  });

  it("400s on an invalid rail value", async () => {
    auth();
    const res = await PATCH(patchReq({ rail: "PAYPAL" }), ctx());
    expect(res.status).toBe(400);
    expect(mockPrisma.brandMembership.update).not.toHaveBeenCalled();
  });

  it("400s when rail is omitted entirely", async () => {
    auth();
    const res = await PATCH(patchReq({}), ctx());
    expect(res.status).toBe(400);
  });

  it("404s for a foreign/unknown brand — no write attempted", async () => {
    auth("creator-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue(null);
    const res = await PATCH(patchReq({ rail: "WISE" }), ctx());
    expect(res.status).toBe(404);
    expect(mockPrisma.brandMembership.update).not.toHaveBeenCalled();
  });

  it("sets STRIPE_CONNECT on the CALLING creator's own membership row", async () => {
    auth("creator-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "mem-1" });
    mockPrisma.brandMembership.update.mockResolvedValue({
      payoutRailOverride: "STRIPE_CONNECT",
    });

    const res = await PATCH(patchReq({ rail: "STRIPE_CONNECT" }), ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true, rail: "STRIPE_CONNECT" });

    expect(mockPrisma.brandMembership.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          brandId_creatorId: { brandId: "brand-A", creatorId: "creator-1" },
        },
      }),
    );
    expect(mockPrisma.brandMembership.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "mem-1" },
        data: { payoutRailOverride: "STRIPE_CONNECT" },
      }),
    );
  });

  it("sets WISE", async () => {
    auth("creator-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "mem-1" });
    mockPrisma.brandMembership.update.mockResolvedValue({
      payoutRailOverride: "WISE",
    });
    const res = await PATCH(patchReq({ rail: "WISE" }), ctx());
    expect(res.status).toBe(200);
    expect(mockPrisma.brandMembership.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { payoutRailOverride: "WISE" } }),
    );
  });

  it("null clears the rail (e.g. switching to PayPal, which has no rail)", async () => {
    auth("creator-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "mem-1" });
    mockPrisma.brandMembership.update.mockResolvedValue({
      payoutRailOverride: null,
    });
    const res = await PATCH(patchReq({ rail: null }), ctx());
    expect(res.status).toBe(200);
    expect(mockPrisma.brandMembership.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { payoutRailOverride: null } }),
    );
  });

  it("does not require the brand to be Wise-connected — no prerequisite probe (creator can't see/fix a brand's integration)", async () => {
    auth("creator-1");
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "mem-1" });
    mockPrisma.brandMembership.update.mockResolvedValue({
      payoutRailOverride: "WISE",
    });
    const res = await PATCH(patchReq({ rail: "WISE" }), ctx());
    expect(res.status).toBe(200);
    // No paymentIntegration mock exists on mockPrisma at all — if the route
    // tried to probe it, this test would throw (prisma.paymentIntegration is
    // undefined here), so a 200 already proves no probe happened.
  });
});
