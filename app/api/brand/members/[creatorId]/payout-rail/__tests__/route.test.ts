/**
 * PATCH /api/brand/members/[creatorId]/payout-rail — per-creator payout prefs
 * (rail override + auto-payout override on BrandMembership).
 *
 * Money-config seam: OWNER-only, act-as guarded, community-blocked; WISE
 * override launch-gated + requires a CONNECTED integration; membership 404;
 * null clears an override (inherit); omitted fields untouched.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireBrandSession = vi.fn();
const mockGuardImpersonation = vi.fn();
const mockBlockCommunity = vi.fn();
const mockAssertLaunch = vi.fn();
const mockMembershipFindUnique = vi.fn();
const mockMembershipUpdate = vi.fn();
const mockIntegrationFindFirst = vi.fn();

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardImpersonation(),
}));
vi.mock("@/lib/community", () => ({
  blockIfCommunityOrg: (...a: unknown[]) => mockBlockCommunity(...a),
}));
vi.mock("@/lib/payout/launch-gate", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/payout/launch-gate")>();
  return {
    ...actual,
    assertPayoutLaunchAllowed: (...a: unknown[]) => mockAssertLaunch(...a),
  };
});
vi.mock("@/lib/prisma", () => ({
  prisma: {
    brandMembership: {
      findUnique: (...a: unknown[]) => mockMembershipFindUnique(...a),
      update: (...a: unknown[]) => mockMembershipUpdate(...a),
    },
    paymentIntegration: {
      findFirst: (...a: unknown[]) => mockIntegrationFindFirst(...a),
    },
  },
}));

import { PATCH } from "../route";
import { PayoutLaunchBlockedError } from "@/lib/payout/launch-gate";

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
  mockAssertLaunch.mockResolvedValue(undefined);
  mockIntegrationFindFirst.mockResolvedValue({ id: "int-1" });
  mockMembershipFindUnique.mockResolvedValue({ id: "mem-1" });
  mockMembershipUpdate.mockResolvedValue({
    payoutRailOverride: "WISE",
    autoPayoutOverride: null,
  });
});

describe("PATCH /api/brand/members/[creatorId]/payout-rail — guards", () => {
  it("MANAGER (VA seat) is refused 403 — money-config is OWNER-only", async () => {
    mockRequireBrandSession.mockResolvedValue({
      brandId: "brand-1",
      teamRole: "MANAGER",
      error: null,
    });
    const res = await PATCH(req({ rail: "WISE" }), params());
    expect(res.status).toBe(403);
    expect(mockMembershipUpdate).not.toHaveBeenCalled();
  });

  it("admin act-as is blocked before any write", async () => {
    mockGuardImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonating" }, { status: 403 }),
    );
    const res = await PATCH(req({ rail: "WISE" }), params());
    expect(res.status).toBe(403);
    expect(mockMembershipUpdate).not.toHaveBeenCalled();
  });

  it("community orgs are blocked", async () => {
    mockBlockCommunity.mockResolvedValue(
      NextResponse.json({ error: "community" }, { status: 403 }),
    );
    const res = await PATCH(req({ rail: "WISE" }), params());
    expect(res.status).toBe(403);
    expect(mockMembershipUpdate).not.toHaveBeenCalled();
  });

  it("empty body → 400 (rail or autoPayout required)", async () => {
    const res = await PATCH(req({}), params());
    expect(res.status).toBe(400);
    expect(mockMembershipUpdate).not.toHaveBeenCalled();
  });

  it("unknown membership → 404 (no probing foreign creator ids)", async () => {
    mockMembershipFindUnique.mockResolvedValue(null);
    const res = await PATCH(req({ rail: "STRIPE_CONNECT" }), params());
    expect(res.status).toBe(404);
    expect(mockMembershipUpdate).not.toHaveBeenCalled();
  });
});

describe("PATCH — WISE override prerequisites", () => {
  it("launch gate blocks a WISE override 403 before any write", async () => {
    mockAssertLaunch.mockRejectedValue(
      new PayoutLaunchBlockedError("WISE", "NOT_ALLOWLISTED"),
    );
    const res = await PATCH(req({ rail: "WISE" }), params());
    expect(res.status).toBe(403);
    expect(mockMembershipUpdate).not.toHaveBeenCalled();
  });

  it("WISE override without a CONNECTED integration → 400", async () => {
    mockIntegrationFindFirst.mockResolvedValue(null);
    const res = await PATCH(req({ rail: "WISE" }), params());
    expect(res.status).toBe(400);
    expect(mockMembershipUpdate).not.toHaveBeenCalled();
  });

  it("a STRIPE_CONNECT override needs NO wise integration probe or gate", async () => {
    const res = await PATCH(req({ rail: "STRIPE_CONNECT" }), params());
    expect(res.status).toBe(200);
    expect(mockAssertLaunch).not.toHaveBeenCalled();
    expect(mockIntegrationFindFirst).not.toHaveBeenCalled();
  });
});

describe("PATCH — writes", () => {
  it("sets the rail override on the SESSION brand's membership row", async () => {
    const res = await PATCH(req({ rail: "WISE" }), params());
    expect(res.status).toBe(200);
    expect(mockMembershipFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          brandId_creatorId: { brandId: "brand-1", creatorId: "creator-1" },
        },
      }),
    );
    expect(mockMembershipUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { payoutRailOverride: "WISE" } }),
    );
  });

  it("null CLEARS the rail override (inherit the brand default)", async () => {
    await PATCH(req({ rail: null }), params());
    expect(mockMembershipUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { payoutRailOverride: null } }),
    );
  });

  it("autoPayout-only PATCH touches ONLY the auto-payout override (rail untouched)", async () => {
    await PATCH(req({ autoPayout: false }), params());
    expect(mockMembershipUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { autoPayoutOverride: false } }),
    );
    // An auto-payout toggle is not a rail selection — no gate/integration read.
    expect(mockAssertLaunch).not.toHaveBeenCalled();
    expect(mockIntegrationFindFirst).not.toHaveBeenCalled();
  });

  it("null clears the auto-payout override (inherit)", async () => {
    await PATCH(req({ autoPayout: null }), params());
    expect(mockMembershipUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { autoPayoutOverride: null } }),
    );
  });
});
