/**
 * GET /api/brand/integrations/paypal/oauth/callback
 *
 * PayPal redirects here after the brand finishes onboarding. Query params
 * include:
 *   - merchantIdInPayPal: the brand's PayPal merchant ID
 *   - permissionsGranted: "true" if they accepted our requested scopes
 *   - consentStatus: "true" if they accepted our ToS / data sharing
 *   - accountStatus: e.g. "BUSINESS_ACCOUNT"
 *   - isEmailConfirmed: "true" if their email is verified
 *
 * We verify the brand's session, save merchantId on PaymentIntegration,
 * call getMerchantStatus to double-check scopes, and redirect to the
 * brand payments settings page with a success or error flag.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import {
  getMerchantStatus,
  isPartnerConfigured,
} from "@/lib/payout/paypal-partner";
import {
  assertPayoutLaunchAllowed,
  PayoutLaunchBlockedError,
} from "@/lib/payout/launch-gate";
import { verifyOAuthState } from "@/app/api/brand/integrations/paypal/oauth/start/route";

const REQUIRED_SCOPES = ["PAYOUT"]; // minimum we need — REFUND is nice-to-have

function redirectWithFlag(
  req: NextRequest,
  flag: "success" | "error",
  message?: string,
): NextResponse {
  const baseUrl = process.env.NEXTAUTH_URL
    ? process.env.NEXTAUTH_URL.replace(/\/$/, "")
    : new URL(req.url).origin;
  const url = new URL(`${baseUrl}/brand/payments`);
  url.searchParams.set("integration", "paypal");
  url.searchParams.set(flag, "true");
  if (message) url.searchParams.set("message", message);
  return NextResponse.redirect(url);
}

export async function GET(req: NextRequest) {
  if (!isPartnerConfigured()) {
    return redirectWithFlag(
      req,
      "error",
      "PayPal OAuth is not enabled on this deployment",
    );
  }

  const { brandId, teamRole, error } = await requireBrandSession();
  if (error) {
    // Session may have expired during the PayPal flow — send them to the
    // neutral notice page (which links to sign-in) and preserve the callback
    // intent via query string.
    //
    // Was `/auth/signin`, a route that does not exist in this app — a 404. It
    // is now /auth/notice for two reasons: it resolves, and it keeps a PayPal
    // OAuth callback (a credential-bearing URL) off any page with a password
    // field — the Google Safe Browsing "deceptive site" shape.
    const signInUrl = new URL(
      `${process.env.NEXTAUTH_URL ?? new URL(req.url).origin}/auth/notice`,
    );
    signInUrl.searchParams.set("reason", "session_expired");
    signInUrl.searchParams.set(
      "callbackUrl",
      `/api/brand/integrations/paypal/oauth/callback${new URL(req.url).search}`,
    );
    return NextResponse.redirect(signInUrl);
  }

  if (teamRole !== "OWNER") {
    return redirectWithFlag(
      req,
      "error",
      "Only owners can manage payment integrations",
    );
  }

  // Act-as must not complete a PayPal onboarding flow (spec 6.1). This returns a
  // JSON 403 (not a redirect) — an impersonating admin should never land here.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  // Launch gate: PayPal is UNCONDITIONALLY blocked this launch (non-negotiable
  // 12). Fail-closed BEFORE getMerchantStatus — redirect with an error flag and
  // make zero provider calls / DB writes. The gate throws for PAYPAL with no read.
  try {
    await assertPayoutLaunchAllowed(brandId!, "PAYPAL");
  } catch (err) {
    if (err instanceof PayoutLaunchBlockedError) {
      return redirectWithFlag(req, "error", err.message);
    }
    throw err;
  }

  const searchParams = new URL(req.url).searchParams;
  const merchantIdInPayPal = searchParams.get("merchantIdInPayPal");
  const permissionsGranted = searchParams.get("permissionsGranted") === "true";
  const consentStatus = searchParams.get("consentStatus") === "true";
  const state = searchParams.get("state");

  // CSRF / session-pivot defense: the state token was signed with brandId at
  // start time. If brand A starts OAuth then brand B finishes it in the same
  // browser, the state won't verify and we reject the callback.
  if (!state || !verifyOAuthState(state, brandId)) {
    return redirectWithFlag(
      req,
      "error",
      "OAuth state mismatch, please restart the PayPal connection from your brand account",
    );
  }

  if (!merchantIdInPayPal) {
    return redirectWithFlag(
      req,
      "error",
      "PayPal did not return a merchant ID",
    );
  }

  if (!permissionsGranted || !consentStatus) {
    await prisma.paymentIntegration.upsert({
      where: { brandId_provider: { brandId, provider: "PAYPAL" } },
      update: {
        paypalFlow: "OAUTH",
        paypalMerchantId: merchantIdInPayPal,
        paypalPermissionsGranted: false,
        paypalOnboardingComplete: false,
        status: "ERROR",
        lastError: "Brand did not grant required PayPal permissions",
        lastTestedAt: new Date(),
      },
      create: {
        brandId,
        provider: "PAYPAL",
        paypalFlow: "OAUTH",
        paypalMerchantId: merchantIdInPayPal,
        paypalPermissionsGranted: false,
        paypalOnboardingComplete: false,
        status: "ERROR",
        lastError: "Brand did not grant required PayPal permissions",
        lastTestedAt: new Date(),
      },
    });
    return redirectWithFlag(
      req,
      "error",
      "Required PayPal permissions were not granted",
    );
  }

  // Verify scopes via the merchant status endpoint.
  let scopesOk = false;
  try {
    const status = await getMerchantStatus(merchantIdInPayPal);
    const allScopes = status.oauth_integrations.flatMap((i) => i.scopes);
    scopesOk =
      status.payments_receivable &&
      REQUIRED_SCOPES.every((s) =>
        allScopes.some((g) => g.toUpperCase().includes(s)),
      );
  } catch (err: unknown) {
    // Non-fatal — we still save the merchantId, but flag onboarding incomplete.
    console.error(
      "[paypal-oauth-callback] getMerchantStatus failed:",
      err instanceof Error ? err.message : "unknown",
    );
    scopesOk = false;
  }

  const now = new Date();
  await prisma.paymentIntegration.upsert({
    where: { brandId_provider: { brandId, provider: "PAYPAL" } },
    update: {
      paypalFlow: "OAUTH",
      paypalMerchantId: merchantIdInPayPal,
      paypalPermissionsGranted: true,
      paypalOnboardingComplete: scopesOk,
      paypalLive: process.env.PAYMENT_MODE === "live",
      status: scopesOk ? "CONNECTED" : "ERROR",
      connectedAt: scopesOk ? now : null,
      lastTestedAt: now,
      lastError: scopesOk ? null : "PayPal did not report required scopes",
    },
    create: {
      brandId,
      provider: "PAYPAL",
      paypalFlow: "OAUTH",
      paypalMerchantId: merchantIdInPayPal,
      paypalPermissionsGranted: true,
      paypalOnboardingComplete: scopesOk,
      paypalLive: process.env.PAYMENT_MODE === "live",
      status: scopesOk ? "CONNECTED" : "ERROR",
      connectedAt: scopesOk ? now : null,
      lastTestedAt: now,
      lastError: scopesOk ? null : "PayPal did not report required scopes",
    },
  });

  if (!scopesOk) {
    return redirectWithFlag(
      req,
      "error",
      "PayPal reported missing payout permissions",
    );
  }

  return redirectWithFlag(req, "success");
}
