/**
 * PATCH /api/brand/members/[creatorId]/payout-rail — auto-payout override on
 * BrandMembership (BrandMembership.autoPayoutOverride).
 *
 * Owner directive (2026-07-23): the RAIL half of this endpoint was removed —
 * a `rail` key in the body is rejected 403, even from an OWNER, even null.
 * Payout method is now set by the creator (PATCH
 * /api/creator/payout-rail/[brandId]). This file covers what remains:
 * autoPayout writes + the guard stack + the rail-rejection.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireBrandSession = vi.fn();
const mockGuardImpersonation = vi.fn();
const mockBlockCommunity = vi.fn();
const mockMembershipFindUnique = vi.fn();
const mockMembershipUpdate = vi.fn();

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardImpersonation(),
}));
vi.mock("@/lib/community", () => ({
  blockIfCommunityOrg: (...a: unknown[]) => mockBlockCommunity(...a),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    brandMembership: {
      findUnique: (...a: unknown[]) => mockMembershipFindUnique(...a),
      update: (...a: unknown[]) => mockMembershipUpdate(...a),
    },
  },
}));

import { PATCH } from "../route";

function req(body: unknown) {
  return new NextRequest(
    "http://localhost/api/brand/members/creator-1/payout-rail",
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}
function params(creatorId = "creator-1") {
  return { params: Promise.resolve({ creatorId }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireBrandSession.mockResolvedValue({
    brandId: "brand-1",
    teamRole: "OWNER",
    error: null,
  });
  mockGuardImpersonation.mockResolvedValue(null);
  mockBlockCommunity.mockResolvedValue(null);
  mockMembershipFindUnique.mockResolvedValue({ id: "mem-1" });
  mockMembershipUpdate.mockResolvedValue({ autoPayoutOverride: false });
});

describe("PATCH /api/brand/members/[creatorId]/payout-rail — guards", () => {
  it("MANAGER (VA seat) is refused 403 — money-config is OWNER-only", async () => {
    mockRequireBrandSession.mockResolvedValue({
      brandId: "brand-1",
      teamRole: "MANAGER",
      error: null,
    });
    const res = await PATCH(req({ autoPayout: false }), params());
    expect(res.status).toBe(403);
    expect(mockMembershipUpdate).not.toHaveBeenCalled();
  });

  it("admin act-as is blocked before any write", async () => {
    mockGuardImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonating" }, { status: 403 }),
    );
    const res = await PATCH(req({ autoPayout: false }), params());
    expect(res.status).toBe(403);
    expect(mockMembershipUpdate).not.toHaveBeenCalled();
  });

  it("community orgs are blocked", async () => {
    mockBlockCommunity.mockResolvedValue(
      NextResponse.json({ error: "community" }, { status: 403 }),
    );
    const res = await PATCH(req({ autoPayout: false }), params());
    expect(res.status).toBe(403);
    expect(mockMembershipUpdate).not.toHaveBeenCalled();
  });

  it("empty body → 400 (autoPayout required)", async () => {
    const res = await PATCH(req({}), params());
    expect(res.status).toBe(400);
    expect(mockMembershipUpdate).not.toHaveBeenCalled();
  });

  it("unknown membership → 404 (no probing foreign creator ids)", async () => {
    mockMembershipFindUnique.mockResolvedValue(null);
    const res = await PATCH(req({ autoPayout: true }), params());
    expect(res.status).toBe(404);
    expect(mockMembershipUpdate).not.toHaveBeenCalled();
  });
});

describe("PATCH — rail is rejected, brand has no write path to it anymore", () => {
  it("a `rail` key in the body → 403, no write, even for an OWNER", async () => {
    const res = await PATCH(req({ rail: "WISE" }), params());
    expect(res.status).toBe(403);
    expect(mockMembershipUpdate).not.toHaveBeenCalled();
  });

  it("`rail: null` is STILL rejected 403 — brands cannot even clear it", async () => {
    const res = await PATCH(req({ rail: null }), params());
    expect(res.status).toBe(403);
    expect(mockMembershipUpdate).not.toHaveBeenCalled();
  });

  it("rail alongside autoPayout in the same body is still rejected 403 (no partial apply)", async () => {
    const res = await PATCH(
      req({ rail: "STRIPE_CONNECT", autoPayout: true }),
      params(),
    );
    expect(res.status).toBe(403);
    expect(mockMembershipUpdate).not.toHaveBeenCalled();
  });
});

describe("PATCH — writes", () => {
  it("sets the auto-payout override on the SESSION brand's membership row", async () => {
    const res = await PATCH(req({ autoPayout: false }), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true, autoPayout: false });

    expect(mockMembershipFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          brandId_creatorId: { brandId: "brand-1", creatorId: "creator-1" },
        },
      }),
    );
    expect(mockMembershipUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { autoPayoutOverride: false } }),
    );
  });

  it("null clears the auto-payout override (inherit)", async () => {
    await PATCH(req({ autoPayout: null }), params());
    expect(mockMembershipUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { autoPayoutOverride: null } }),
    );
  });

  it("autoPayout: true sets it explicitly true", async () => {
    mockMembershipUpdate.mockResolvedValue({ autoPayoutOverride: true });
    const res = await PATCH(req({ autoPayout: true }), params());
    expect(res.status).toBe(200);
    expect(mockMembershipUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { autoPayoutOverride: true } }),
    );
  });
});
