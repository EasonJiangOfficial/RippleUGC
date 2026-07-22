/**
 * Integration tests for POST /api/brand/integrations/paypal/oauth/start.
 *
 * Validates:
 *  - 401 when unauthenticated (session helper returns error response)
 *  - 403 when teamRole is not OWNER
 *  - 503 when PAYPAL_PARTNER_CLIENT_ID is not configured
 *  - 200 with { actionUrl, partnerReferralId } when env set + mocked
 *    createPartnerReferral, and upserts a PENDING PaymentIntegration row
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

// ── Hoisted mocks ──────────────────────────────────────────────────────────
const mocks = vi.hoisted(() => ({
  prisma: {
    paymentIntegration: {
      upsert: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
    },
  },
  requireBrandSession: vi.fn(),
  guardAdminImpersonation: vi.fn(),
  assertPayoutLaunchAllowed: vi.fn(),
  createPartnerReferral: vi.fn(),
  isPartnerConfigured: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: mocks.requireBrandSession,
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mocks.guardAdminImpersonation(),
}));
// PayPal is UNCONDITIONALLY launch-blocked (non-negotiable 12). Keep the real
// PayoutLaunchBlockedError for the route's `instanceof`; drive the gate here.
vi.mock("@/lib/payout/launch-gate", async (importActual) => {
  const actual = await importActual<
    typeof import("@/lib/payout/launch-gate")
  >();
  return {
    ...actual,
    assertPayoutLaunchAllowed: mocks.assertPayoutLaunchAllowed,
  };
});
vi.mock("@/lib/payout/paypal-partner", () => ({
  createPartnerReferral: mocks.createPartnerReferral,
  isPartnerConfigured: mocks.isPartnerConfigured,
}));

// ── Imports (after mocks) ──────────────────────────────────────────────────
import { POST } from "@/app/api/brand/integrations/paypal/oauth/start/route";
import { PayoutLaunchBlockedError } from "@/lib/payout/launch-gate";

function postReq(): NextRequest {
  return new NextRequest(
    "http://localhost/api/brand/integrations/paypal/oauth/start",
    { method: "POST" },
  );
}

function seedOwner(brandId = "brand-1") {
  mocks.requireBrandSession.mockResolvedValue({
    userId: brandId,
    brandId,
    teamRole: "OWNER",
    error: null,
  });
}

describe("POST /api/brand/integrations/paypal/oauth/start", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NEXTAUTH_SECRET", "test-secret-for-oauth-state-signing");
    mocks.isPartnerConfigured.mockReturnValue(true);
    mocks.prisma.paymentIntegration.upsert.mockResolvedValue({});
    mocks.prisma.user.findUnique.mockResolvedValue({
      email: "owner@brand.co",
    });
    mocks.guardAdminImpersonation.mockResolvedValue(null); // not impersonating
    // Default OPEN so the underlying OAuth logic (deferred workstream) is still
    // covered. Production keeps PayPal blocked via the real gate.
    mocks.assertPayoutLaunchAllowed.mockResolvedValue(undefined);
  });

  it("launch gate blocks PayPal → 403 fail-closed, no provider call, no write", async () => {
    seedOwner();
    mocks.assertPayoutLaunchAllowed.mockRejectedValue(
      new PayoutLaunchBlockedError("PAYPAL", "PAYPAL_BLOCKED"),
    );

    const res = await POST(postReq());
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.reason).toBe("PAYPAL_BLOCKED");
    expect(mocks.createPartnerReferral).not.toHaveBeenCalled();
    expect(mocks.prisma.paymentIntegration.upsert).not.toHaveBeenCalled();
  });

  it("admin act-as → blocked by the impersonation guard, no provider call", async () => {
    seedOwner();
    mocks.guardAdminImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonation" }, { status: 403 }),
    );

    const res = await POST(postReq());
    expect(res.status).toBe(403);
    expect(mocks.createPartnerReferral).not.toHaveBeenCalled();
    expect(mocks.prisma.paymentIntegration.upsert).not.toHaveBeenCalled();
  });

  it("returns 401 when unauthenticated", async () => {
    mocks.requireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await POST(postReq());
    expect(res.status).toBe(401);
    expect(mocks.createPartnerReferral).not.toHaveBeenCalled();
  });

  it("returns 403 for non-OWNER roles", async () => {
    mocks.requireBrandSession.mockResolvedValue({
      userId: "u1",
      brandId: "brand-1",
      teamRole: "MANAGER",
      error: null,
    });

    const res = await POST(postReq());
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toMatch(/owners/i);
    expect(mocks.createPartnerReferral).not.toHaveBeenCalled();
    expect(mocks.prisma.paymentIntegration.upsert).not.toHaveBeenCalled();
  });

  it("returns 503 when PayPal Partner env is not configured", async () => {
    seedOwner();
    mocks.isPartnerConfigured.mockReturnValue(false);

    const res = await POST(postReq());
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error).toMatch(/not enabled/i);
    expect(mocks.createPartnerReferral).not.toHaveBeenCalled();
  });

  it("returns 400 when the brand has no email on file", async () => {
    seedOwner();
    mocks.prisma.user.findUnique.mockResolvedValue({ email: null });

    const res = await POST(postReq());
    expect(res.status).toBe(400);
    expect(mocks.createPartnerReferral).not.toHaveBeenCalled();
  });

  it("200: calls createPartnerReferral + upserts PENDING row + returns actionUrl", async () => {
    seedOwner("brand-happy");
    mocks.createPartnerReferral.mockResolvedValue({
      actionUrl: "https://paypal.com/bizsignup/entry?token=abc",
      partnerReferralId: "REF_ABC",
    });

    const res = await POST(postReq());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      actionUrl: "https://paypal.com/bizsignup/entry?token=abc",
      partnerReferralId: "REF_ABC",
    });

    expect(mocks.createPartnerReferral).toHaveBeenCalledTimes(1);
    const callArg = mocks.createPartnerReferral.mock.calls[0]?.[0] as {
      brandId: string;
      brandEmail: string;
      returnUrl: string;
    };
    expect(callArg.brandId).toBe("brand-happy");
    expect(callArg.brandEmail).toBe("owner@brand.co");
    expect(callArg.returnUrl).toMatch(
      /\/api\/brand\/integrations\/paypal\/oauth\/callback(\?|$)/,
    );
    // State param is embedded for CSRF defense
    expect(callArg.returnUrl).toMatch(/[?&]state=/);

    // PENDING row upserted with flow=OAUTH
    expect(mocks.prisma.paymentIntegration.upsert).toHaveBeenCalledTimes(1);
    const upsertArg = mocks.prisma.paymentIntegration.upsert.mock.calls[0]?.[0] as {
      where: { brandId_provider: { brandId: string; provider: string } };
      update: Record<string, unknown>;
      create: Record<string, unknown>;
    };
    expect(upsertArg.where).toEqual({
      brandId_provider: { brandId: "brand-happy", provider: "PAYPAL" },
    });
    expect(upsertArg.update).toMatchObject({
      paypalFlow: "OAUTH",
      paypalOnboardingComplete: false,
    });
    expect(upsertArg.create).toMatchObject({
      brandId: "brand-happy",
      provider: "PAYPAL",
      status: "PENDING",
      paypalFlow: "OAUTH",
    });
  });

  it("502 when createPartnerReferral throws (PayPal outage, etc.)", async () => {
    seedOwner();
    mocks.createPartnerReferral.mockRejectedValue(
      new Error("PayPal request timed out"),
    );

    const res = await POST(postReq());
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.error).toBe("PayPal request timed out");
  });
});
