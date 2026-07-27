/**
 * Tests for PATCH + GET /api/brand/payout-method.
 *
 * Money-config seam: auth (creator 401/403, admin act-as guard), community block,
 * zod enum validation, the server-side WISE prerequisite, session-scoped write, and
 * the exact persisted enum.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireBrandSession = vi.fn();
const mockGuardImpersonation = vi.fn();
const mockBlockIfCommunityOrg = vi.fn();
const mockUserUpdate = vi.fn();
const mockUserFindUnique = vi.fn();
const mockPaymentIntegrationFindFirst = vi.fn();
const mockUsableFunding = vi.fn();
const mockStripeConnectEnabled = vi.fn();
const mockWisePayoutsEnabled = vi.fn();
const mockAssertPayoutLaunchAllowed = vi.fn();

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardImpersonation(),
}));
vi.mock("@/lib/community", () => ({
  blockIfCommunityOrg: (...a: unknown[]) => mockBlockIfCommunityOrg(...a),
}));
vi.mock("@/lib/stripe/connect-funding", () => ({
  brandHasUsableConnectFundingSource: (...a: unknown[]) => mockUsableFunding(...a),
}));
vi.mock("@/lib/site-settings", () => ({
  getStripeConnectEnabled: (...a: unknown[]) => mockStripeConnectEnabled(...a),
  getWisePayoutsEnabled: (...a: unknown[]) => mockWisePayoutsEnabled(...a),
}));
// Launch gate (spec 3.1) — keep the real PayoutLaunchBlockedError for the
// route's `instanceof` check; drive the throwing gate from the test.
vi.mock("@/lib/payout/launch-gate", async (importActual) => {
  const actual = await importActual<
    typeof import("@/lib/payout/launch-gate")
  >();
  return {
    ...actual,
    assertPayoutLaunchAllowed: (...a: unknown[]) =>
      mockAssertPayoutLaunchAllowed(...a),
  };
});
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      update: (...a: unknown[]) => mockUserUpdate(...a),
      findUnique: (...a: unknown[]) => mockUserFindUnique(...a),
    },
    paymentIntegration: {
      findFirst: (...a: unknown[]) => mockPaymentIntegrationFindFirst(...a),
    },
  },
}));

import { PATCH, GET } from "../route";
import { PayoutLaunchBlockedError } from "@/lib/payout/launch-gate";

function patchReq(body: unknown): NextRequest {
  return new NextRequest("https://app.example.com/api/brand/payout-method", {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

describe("PATCH /api/brand/payout-method", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireBrandSession.mockResolvedValue({
      brandId: "brand-1",
      teamRole: "OWNER",
      error: null,
    });
    mockGuardImpersonation.mockResolvedValue(null);
    mockBlockIfCommunityOrg.mockResolvedValue(null);
    mockPaymentIntegrationFindFirst.mockResolvedValue({ id: "int-1" });
    mockUserUpdate.mockResolvedValue({});
    // Default: brand is launch-enabled for the requested rail (gate passes).
    mockAssertPayoutLaunchAllowed.mockResolvedValue(undefined);
  });

  it("launch gate OFF for WISE → 403 fail-closed, no prerequisite read, no write", async () => {
    mockAssertPayoutLaunchAllowed.mockRejectedValue(
      new PayoutLaunchBlockedError("WISE", "NOT_ALLOWLISTED"),
    );

    const res = await PATCH(patchReq({ method: "WISE" }));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.reason).toBe("NOT_ALLOWLISTED");
    expect(mockAssertPayoutLaunchAllowed).toHaveBeenCalledWith("brand-1", "WISE");
    expect(mockPaymentIntegrationFindFirst).not.toHaveBeenCalled();
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("autoPayout-only PATCH persists brandAutoPayoutEnabled and skips the launch gate + Wise prereq (not a rail selection)", async () => {
    const res = await PATCH(patchReq({ autoPayout: false }));
    expect(res.status).toBe(200);
    expect(mockUserUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "brand-1" },
        data: { brandAutoPayoutEnabled: false },
      }),
    );
    expect(mockAssertPayoutLaunchAllowed).not.toHaveBeenCalled();
  });

  it("method + autoPayout in one PATCH persists both fields", async () => {
    const res = await PATCH(
      patchReq({ method: "STRIPE_CONNECT", autoPayout: true }),
    );
    expect(res.status).toBe(200);
    expect(mockUserUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          brandPayoutMethod: "STRIPE_CONNECT",
          brandAutoPayoutEnabled: true,
        },
      }),
    );
  });

  it("maps WISE→WISE and STRIPE_CONNECT→CONNECT when calling the gate", async () => {
    await PATCH(patchReq({ method: "WISE" }));
    expect(mockAssertPayoutLaunchAllowed).toHaveBeenCalledWith("brand-1", "WISE");

    mockAssertPayoutLaunchAllowed.mockClear();

    await PATCH(patchReq({ method: "STRIPE_CONNECT" }));
    expect(mockAssertPayoutLaunchAllowed).toHaveBeenCalledWith(
      "brand-1",
      "CONNECT",
    );
  });

  it("creator/no-brand session → 401, no write", async () => {
    mockRequireBrandSession.mockResolvedValue({
      brandId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await PATCH(patchReq({ method: "WISE" }));
    expect(res.status).toBe(401);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("Codex F2: a MANAGER (VA seat) session → 403, no write", async () => {
    mockRequireBrandSession.mockResolvedValue({
      brandId: "brand-1",
      teamRole: "MANAGER",
      error: null,
    });

    const res = await PATCH(patchReq({ method: "WISE" }));
    expect(res.status).toBe(403);
    expect(mockUserUpdate).not.toHaveBeenCalled();
    // Gated BEFORE the impersonation/community/prereq checks even run.
    expect(mockGuardImpersonation).not.toHaveBeenCalled();
    expect(mockPaymentIntegrationFindFirst).not.toHaveBeenCalled();
  });

  it("Codex F2: an undefined teamRole → 403, no write (fails closed)", async () => {
    mockRequireBrandSession.mockResolvedValue({
      brandId: "brand-1",
      error: null,
    });

    const res = await PATCH(patchReq({ method: "STRIPE_CONNECT" }));
    expect(res.status).toBe(403);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("admin act-as → blocked by the impersonation guard, no write", async () => {
    mockGuardImpersonation.mockResolvedValue(
      NextResponse.json({ error: "forbidden" }, { status: 403 }),
    );

    const res = await PATCH(patchReq({ method: "WISE" }));
    expect(res.status).toBe(403);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("community org → blocked, no write", async () => {
    mockBlockIfCommunityOrg.mockResolvedValue(
      NextResponse.json({ error: "community" }, { status: 403 }),
    );

    const res = await PATCH(patchReq({ method: "STRIPE_CONNECT" }));
    expect(res.status).toBe(403);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("invalid enum → 400, no write", async () => {
    const res = await PATCH(patchReq({ method: "VENMO" }));
    expect(res.status).toBe(400);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("malformed JSON body → 400, no write", async () => {
    const bad = new NextRequest("https://app.example.com/api/brand/payout-method", {
      method: "PATCH",
      body: "{not json",
      headers: { "Content-Type": "application/json" },
    });
    const res = await PATCH(bad);
    expect(res.status).toBe(400);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("WISE without a CONNECTED integration → 400, no write", async () => {
    mockPaymentIntegrationFindFirst.mockResolvedValue(null);

    const res = await PATCH(patchReq({ method: "WISE" }));
    expect(res.status).toBe(400);
    expect(mockUserUpdate).not.toHaveBeenCalled();
    // Prerequisite re-checked with status=CONNECTED filter.
    expect(mockPaymentIntegrationFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          brandId: "brand-1",
          provider: "WISE",
          status: "CONNECTED",
        }),
      }),
    );
  });

  it("WISE with a CONNECTED integration → writes exactly WISE, scoped to the session brand", async () => {
    const res = await PATCH(patchReq({ method: "WISE" }));
    expect(res.status).toBe(200);
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: "brand-1" }, // session-scoped — brand A can never target brand B
      data: { brandPayoutMethod: "WISE" },
    });
  });

  it("STRIPE_CONNECT → writes without any Wise prerequisite check", async () => {
    const res = await PATCH(patchReq({ method: "STRIPE_CONNECT" }));
    expect(res.status).toBe(200);
    expect(mockPaymentIntegrationFindFirst).not.toHaveBeenCalled();
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: "brand-1" },
      data: { brandPayoutMethod: "STRIPE_CONNECT" },
    });
  });
});

describe("GET /api/brand/payout-method", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireBrandSession.mockResolvedValue({ brandId: "brand-1", error: null });
    mockStripeConnectEnabled.mockResolvedValue(true);
    mockWisePayoutsEnabled.mockResolvedValue(true);
  });

  it("creator/no-brand session → 401", async () => {
    mockRequireBrandSession.mockResolvedValue({
      brandId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await GET();
    expect(res.status).toBe(401);
  });

  it("returns method + prerequisite flags + kill-switch availability", async () => {
    mockUserFindUnique.mockResolvedValue({ brandPayoutMethod: "WISE" });
    mockPaymentIntegrationFindFirst.mockResolvedValue({ id: "int-1" });
    mockUsableFunding.mockResolvedValue(false);

    const res = await GET();
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json).toEqual({
      method: "WISE",
      // Per-creator rails: the brand-level auto-payout default rides along.
      // Missing column on the mocked row → true (back-compat default).
      autoPayoutEnabled: true,
      hasConnectedWise: true,
      hasActiveConnectFunding: false,
      stripeConnectEnabled: true,
      wisePayoutsEnabled: true,
    });
  });

  it("carries a persisted brandAutoPayoutEnabled=false through the GET", async () => {
    mockUserFindUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
      brandAutoPayoutEnabled: false,
    });
    mockPaymentIntegrationFindFirst.mockResolvedValue(null);
    mockUsableFunding.mockResolvedValue(true);

    const res = await GET();
    const json = await res.json();
    expect(json.autoPayoutEnabled).toBe(false);
  });

  it("Codex F1: surfaces a kill switch flipped OFF (fresh read)", async () => {
    mockUserFindUnique.mockResolvedValue({ brandPayoutMethod: "WISE" });
    mockPaymentIntegrationFindFirst.mockResolvedValue({ id: "int-1" });
    mockUsableFunding.mockResolvedValue(true);
    mockWisePayoutsEnabled.mockResolvedValue(false);

    const res = await GET();
    const json = await res.json();
    expect(json.wisePayoutsEnabled).toBe(false);
    expect(json.stripeConnectEnabled).toBe(true);
    // Availability is read FRESH so an admin flip is not masked by the 30s cache.
    expect(mockWisePayoutsEnabled).toHaveBeenCalledWith({ fresh: true });
  });

  it("defaults to STRIPE_CONNECT when the column is unset (back-compat)", async () => {
    mockUserFindUnique.mockResolvedValue({});
    mockPaymentIntegrationFindFirst.mockResolvedValue(null);
    mockUsableFunding.mockResolvedValue(true);

    const res = await GET();
    const json = await res.json();
    expect(json.method).toBe("STRIPE_CONNECT");
    expect(json.hasConnectedWise).toBe(false);
    expect(json.hasActiveConnectFunding).toBe(true);
  });
});
