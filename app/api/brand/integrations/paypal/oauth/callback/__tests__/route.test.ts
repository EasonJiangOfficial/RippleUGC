/**
 * Integration tests for GET /api/brand/integrations/paypal/oauth/callback.
 *
 * Validates:
 *  - Unauthenticated → redirect to sign-in with the callback URL preserved
 *  - Missing merchantIdInPayPal → redirect to /brand/payments with error=true
 *  - Happy path → PaymentIntegration upsert sets paypalFlow=OAUTH + merchantId +
 *    paypalOnboardingComplete=true when merchantStatus has payout scope
 *  - Partial permissions (permissionsGranted=false) → row saved with
 *    paypalPermissionsGranted=false + ERROR status
 *  - Full permissions + scopes → CONNECTED + onboardingComplete=true
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

// ── Hoisted mocks ──────────────────────────────────────────────────────────
const mocks = vi.hoisted(() => ({
  prisma: {
    paymentIntegration: {
      upsert: vi.fn(),
    },
  },
  requireBrandSession: vi.fn(),
  guardAdminImpersonation: vi.fn(),
  assertPayoutLaunchAllowed: vi.fn(),
  getMerchantStatus: vi.fn(),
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
  getMerchantStatus: mocks.getMerchantStatus,
  isPartnerConfigured: mocks.isPartnerConfigured,
}));

// ── Imports (after mocks) ──────────────────────────────────────────────────
import { GET } from "@/app/api/brand/integrations/paypal/oauth/callback/route";
import { PayoutLaunchBlockedError } from "@/lib/payout/launch-gate";

function callbackReq(params: Record<string, string>): NextRequest {
  const url = new URL(
    "http://localhost/api/brand/integrations/paypal/oauth/callback",
  );
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, v);
  }
  return new NextRequest(url.toString(), { method: "GET" });
}

/**
 * Generate a valid state token for the given brand ID. Mirrors the signing
 * logic in `start/route.ts::signOAuthState`. Tests that want to exercise the
 * CSRF happy path should include this in their callback params.
 */
function validState(brandId: string): string {
  const crypto = require("crypto");
  const secret = process.env.NEXTAUTH_SECRET ?? "test-secret-for-oauth-state-signing";
  const payload = `${brandId}.${Date.now()}`;
  const sig = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

function seedOwner(brandId = "brand-cb") {
  mocks.requireBrandSession.mockResolvedValue({
    userId: brandId,
    brandId,
    teamRole: "OWNER",
    error: null,
  });
}

describe("GET /api/brand/integrations/paypal/oauth/callback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isPartnerConfigured.mockReturnValue(true);
    mocks.prisma.paymentIntegration.upsert.mockResolvedValue({});
    mocks.guardAdminImpersonation.mockResolvedValue(null); // not impersonating
    // Default OPEN so the underlying OAuth callback logic (deferred workstream)
    // stays covered. Production keeps PayPal blocked via the real gate.
    mocks.assertPayoutLaunchAllowed.mockResolvedValue(undefined);
    // Force redirects to use req origin (not a deploy-env base URL).
    vi.stubEnv("NEXTAUTH_URL", "http://localhost");
    vi.stubEnv("PAYMENT_MODE", "sandbox");
    vi.stubEnv("NEXTAUTH_SECRET", "test-secret-for-oauth-state-signing");
  });

  it("launch gate blocks PayPal → error redirect, no getMerchantStatus, no upsert", async () => {
    seedOwner("brand-cb");
    mocks.assertPayoutLaunchAllowed.mockRejectedValue(
      new PayoutLaunchBlockedError("PAYPAL", "PAYPAL_BLOCKED"),
    );

    const res = await GET(
      callbackReq({
        merchantIdInPayPal: "MERCH_1",
        state: validState("brand-cb"),
        permissionsGranted: "true",
        consentStatus: "true",
      }),
    );

    const locUrl = new URL(res.headers.get("location")!);
    expect(locUrl.searchParams.get("error")).toBe("true");
    expect(mocks.getMerchantStatus).not.toHaveBeenCalled();
    expect(mocks.prisma.paymentIntegration.upsert).not.toHaveBeenCalled();
  });

  it("admin act-as → blocked by the impersonation guard (403), no upsert", async () => {
    seedOwner("brand-cb");
    mocks.guardAdminImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonation" }, { status: 403 }),
    );

    const res = await GET(
      callbackReq({
        merchantIdInPayPal: "MERCH_1",
        state: validState("brand-cb"),
        permissionsGranted: "true",
        consentStatus: "true",
      }),
    );

    expect(res.status).toBe(403);
    expect(mocks.getMerchantStatus).not.toHaveBeenCalled();
    expect(mocks.prisma.paymentIntegration.upsert).not.toHaveBeenCalled();
  });

  it("unauthenticated → redirects to /auth/notice with callbackUrl preserving query", async () => {
    mocks.requireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await GET(
      callbackReq({
        merchantIdInPayPal: "MERCH_1",
        state: validState("brand-cb"),
        permissionsGranted: "true",
        consentStatus: "true",
      }),
    );

    expect(res.status).toBe(307); // NextResponse.redirect default
    const location = res.headers.get("location");
    expect(location).toBeTruthy();
    const locUrl = new URL(location!);
    // Was "/auth/signin" — a route that does not exist in this app (a 404).
    // /auth/notice resolves AND keeps a credential-bearing OAuth callback off
    // any page with a password field (Google Safe Browsing "deceptive site").
    expect(locUrl.pathname).toBe("/auth/notice");
    const callbackUrl = locUrl.searchParams.get("callbackUrl");
    expect(callbackUrl).toContain(
      "/api/brand/integrations/paypal/oauth/callback",
    );
    expect(callbackUrl).toContain("merchantIdInPayPal=MERCH_1");
    expect(mocks.prisma.paymentIntegration.upsert).not.toHaveBeenCalled();
  });

  it("missing merchantIdInPayPal → redirects to /brand/payments?error=true", async () => {
    seedOwner();

    const res = await GET(
      callbackReq({
        state: validState("brand-cb"),
        permissionsGranted: "true",
        consentStatus: "true",
      }),
    );

    const locUrl = new URL(res.headers.get("location")!);
    expect(locUrl.pathname).toBe("/brand/payments");
    expect(locUrl.searchParams.get("integration")).toBe("paypal");
    expect(locUrl.searchParams.get("error")).toBe("true");
    expect(mocks.prisma.paymentIntegration.upsert).not.toHaveBeenCalled();
  });

  it("CSRF: state signed for different brand → redirect with error, no upsert", async () => {
    seedOwner("brand-cb"); // session = brand-cb
    const wrongState = validState("different-brand"); // state signed for someone else

    const res = await GET(
      callbackReq({
        merchantIdInPayPal: "MERCH_X",
        state: wrongState,
        permissionsGranted: "true",
        consentStatus: "true",
      }),
    );

    const locUrl = new URL(res.headers.get("location")!);
    expect(locUrl.searchParams.get("error")).toBe("true");
    expect(locUrl.searchParams.get("message")).toMatch(/state mismatch/i);
    expect(mocks.prisma.paymentIntegration.upsert).not.toHaveBeenCalled();
  });

  it("CSRF: missing state param → redirect with error, no upsert", async () => {
    seedOwner("brand-cb");

    const res = await GET(
      callbackReq({
        merchantIdInPayPal: "MERCH_X",
        permissionsGranted: "true",
        consentStatus: "true",
        // no state param
      }),
    );

    const locUrl = new URL(res.headers.get("location")!);
    expect(locUrl.searchParams.get("error")).toBe("true");
    expect(mocks.prisma.paymentIntegration.upsert).not.toHaveBeenCalled();
  });

  it("CSRF: tampered state signature → rejected", async () => {
    seedOwner("brand-cb");
    const good = validState("brand-cb");
    const tampered = good.slice(0, -3) + "xxx"; // corrupt signature tail

    const res = await GET(
      callbackReq({
        merchantIdInPayPal: "MERCH_X",
        state: tampered,
        permissionsGranted: "true",
        consentStatus: "true",
      }),
    );

    expect(new URL(res.headers.get("location")!).searchParams.get("error")).toBe("true");
    expect(mocks.prisma.paymentIntegration.upsert).not.toHaveBeenCalled();
  });

  it("permissions not granted → saves merchantId with paypalPermissionsGranted=false + ERROR status", async () => {
    seedOwner("brand-missing-scope");

    const res = await GET(
      callbackReq({
        merchantIdInPayPal: "MERCH_NO_PERM",
        state: validState("brand-missing-scope"),
        permissionsGranted: "false",
        consentStatus: "true",
      }),
    );

    const locUrl = new URL(res.headers.get("location")!);
    expect(locUrl.searchParams.get("error")).toBe("true");

    expect(mocks.prisma.paymentIntegration.upsert).toHaveBeenCalledTimes(1);
    const arg = mocks.prisma.paymentIntegration.upsert.mock.calls[0]?.[0] as {
      update: Record<string, unknown>;
      create: Record<string, unknown>;
    };
    expect(arg.update).toMatchObject({
      paypalFlow: "OAUTH",
      paypalMerchantId: "MERCH_NO_PERM",
      paypalPermissionsGranted: false,
      paypalOnboardingComplete: false,
      status: "ERROR",
    });
    expect(arg.create).toMatchObject({
      paypalPermissionsGranted: false,
      status: "ERROR",
    });
    // getMerchantStatus is skipped when permissions weren't granted
    expect(mocks.getMerchantStatus).not.toHaveBeenCalled();
  });

  it("full permissions + payout scope → CONNECTED + onboardingComplete=true + redirect success=true", async () => {
    seedOwner("brand-happy");
    mocks.getMerchantStatus.mockResolvedValue({
      merchantId: "MERCH_OK",
      payments_receivable: true,
      primary_email_confirmed: true,
      oauth_integrations: [
        {
          integration_type: "OAUTH_THIRD_PARTY",
          scopes: ["https://uri.paypal.com/services/payments/PAYOUT"],
        },
      ],
    });

    const res = await GET(
      callbackReq({
        merchantIdInPayPal: "MERCH_OK",
        state: validState("brand-happy"),
        permissionsGranted: "true",
        consentStatus: "true",
      }),
    );

    const locUrl = new URL(res.headers.get("location")!);
    expect(locUrl.pathname).toBe("/brand/payments");
    expect(locUrl.searchParams.get("success")).toBe("true");
    expect(locUrl.searchParams.get("error")).toBeNull();

    expect(mocks.getMerchantStatus).toHaveBeenCalledWith("MERCH_OK");
    const arg = mocks.prisma.paymentIntegration.upsert.mock.calls[0]?.[0] as {
      update: Record<string, unknown>;
      create: Record<string, unknown>;
    };
    expect(arg.update).toMatchObject({
      paypalFlow: "OAUTH",
      paypalMerchantId: "MERCH_OK",
      paypalPermissionsGranted: true,
      paypalOnboardingComplete: true,
      status: "CONNECTED",
    });
    expect(arg.create).toMatchObject({
      paypalPermissionsGranted: true,
      paypalOnboardingComplete: true,
      status: "CONNECTED",
    });
  });

  it("partial scopes (no payout) → ERROR + onboardingComplete=false", async () => {
    seedOwner();
    mocks.getMerchantStatus.mockResolvedValue({
      merchantId: "MERCH_PARTIAL",
      payments_receivable: true,
      primary_email_confirmed: true,
      oauth_integrations: [
        {
          integration_type: "OAUTH_THIRD_PARTY",
          scopes: ["https://uri.paypal.com/services/payments/REFUND"],
        },
      ],
    });

    const res = await GET(
      callbackReq({
        merchantIdInPayPal: "MERCH_PARTIAL",
        state: validState("brand-cb"),
        permissionsGranted: "true",
        consentStatus: "true",
      }),
    );

    const locUrl = new URL(res.headers.get("location")!);
    expect(locUrl.searchParams.get("error")).toBe("true");

    const arg = mocks.prisma.paymentIntegration.upsert.mock.calls[0]?.[0] as {
      update: Record<string, unknown>;
    };
    expect(arg.update).toMatchObject({
      paypalPermissionsGranted: true,
      paypalOnboardingComplete: false,
      status: "ERROR",
    });
  });

  it("getMerchantStatus throws → saves merchantId, marks onboarding incomplete, redirects error", async () => {
    seedOwner();
    mocks.getMerchantStatus.mockRejectedValue(
      new Error("PayPal request timed out"),
    );

    const res = await GET(
      callbackReq({
        merchantIdInPayPal: "MERCH_ERR",
        state: validState("brand-cb"),
        permissionsGranted: "true",
        consentStatus: "true",
      }),
    );

    const locUrl = new URL(res.headers.get("location")!);
    expect(locUrl.searchParams.get("error")).toBe("true");

    const arg = mocks.prisma.paymentIntegration.upsert.mock.calls[0]?.[0] as {
      update: Record<string, unknown>;
    };
    expect(arg.update).toMatchObject({
      paypalMerchantId: "MERCH_ERR",
      paypalOnboardingComplete: false,
      status: "ERROR",
    });
  });
});
