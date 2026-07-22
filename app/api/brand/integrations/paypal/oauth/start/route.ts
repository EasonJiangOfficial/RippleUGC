/**
 * POST /api/brand/integrations/paypal/oauth/start
 *
 * Initiates the PayPal Partner onboarding flow. Calls the PayPal Partner
 * Referrals API with our platform credentials to get a brand-specific
 * onboarding URL, which the frontend then redirects the brand to.
 *
 * Preconditions:
 *  - Authenticated brand session (OWNER role)
 *  - PAYPAL_PARTNER_* env vars configured (returns 503 otherwise)
 *
 * Response: { actionUrl, partnerReferralId }
 */
import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { requireBrandSession } from "@/lib/brand-auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import {
  createPartnerReferral,
  isPartnerConfigured,
} from "@/lib/payout/paypal-partner";
import {
  assertPayoutLaunchAllowed,
  PayoutLaunchBlockedError,
} from "@/lib/payout/launch-gate";
import { blockIfCommunityOrg } from "@/lib/community";

/**
 * Sign a CSRF state token binding brandId + timestamp with HMAC-SHA256.
 * Callback verifies the returning brand matches who started the flow,
 * closing the session-pivot attack where brand A starts OAuth then brand
 * B finishes it in the same browser.
 */
export function signOAuthState(brandId: string): string {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) {
    throw new Error("NEXTAUTH_SECRET is not set — cannot sign OAuth state");
  }
  const payload = `${brandId}.${Date.now()}`;
  const sig = crypto
    .createHmac("sha256", secret)
    .update(payload)
    .digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyOAuthState(
  state: string,
  expectedBrandId: string,
  maxAgeMs = 60 * 60 * 1000, // 1 hour — enough for slow PayPal flow, short enough to limit replay
): boolean {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) return false;
  const [brandId, tsStr, sig] = state.split(".");
  if (!brandId || !tsStr || !sig) return false;
  if (brandId !== expectedBrandId) return false;
  const ts = Number(tsStr);
  if (!Number.isFinite(ts) || Date.now() - ts > maxAgeMs) return false;
  const expectedSig = crypto
    .createHmac("sha256", secret)
    .update(`${brandId}.${ts}`)
    .digest("base64url");
  // Constant-time comparison
  try {
    return crypto.timingSafeEqual(
      Buffer.from(sig, "base64url"),
      Buffer.from(expectedSig, "base64url"),
    );
  } catch {
    return false;
  }
}

export async function POST(req: NextRequest) {
  const { brandId, userId, teamRole, error } = await requireBrandSession();
  if (error) return error;

  if (teamRole !== "OWNER") {
    return NextResponse.json(
      { error: "Only owners can manage payment integrations" },
      { status: 403 },
    );
  }

  // Act-as must not start a PayPal onboarding flow (spec 6.1 — money-config).
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  // COMMUNITY orgs are metrics-only — no payment integrations.
  const communityBlocked = await blockIfCommunityOrg(brandId!);
  if (communityBlocked) return communityBlocked;

  // Launch gate: PayPal is UNCONDITIONALLY blocked this launch (non-negotiable
  // 12 / spec §2 non-goals). Fail-closed BEFORE any PayPal provider call — the
  // gate throws for PAYPAL without any settings read, so createPartnerReferral
  // never runs. The OAuth logic below stays intact for the deferred workstream.
  try {
    await assertPayoutLaunchAllowed(brandId!, "PAYPAL");
  } catch (err) {
    if (err instanceof PayoutLaunchBlockedError) {
      return NextResponse.json(
        { error: err.message, reason: err.reason },
        { status: 403 },
      );
    }
    throw err;
  }

  if (!isPartnerConfigured()) {
    return NextResponse.json(
      {
        error:
          "PayPal Platform Partner onboarding is not enabled on this deployment.",
      },
      { status: 503 },
    );
  }

  // Look up brand email for the referral (required by PayPal for prefill).
  const brand = await prisma.user.findUnique({
    where: { id: brandId },
    select: { email: true },
  });
  if (!brand?.email) {
    return NextResponse.json(
      { error: "Brand account is missing an email address" },
      { status: 400 },
    );
  }

  // Build the absolute callback URL PayPal will redirect back to,
  // embedding a signed state param so the callback can verify that the
  // returning brand matches who initiated the flow (CSRF / session pivot).
  const baseUrl = resolveBaseUrl(req);
  const state = signOAuthState(brandId);
  const returnUrl = `${baseUrl}/api/brand/integrations/paypal/oauth/callback?state=${encodeURIComponent(state)}`;

  try {
    const { actionUrl, partnerReferralId } = await createPartnerReferral({
      brandId,
      brandEmail: brand.email,
      returnUrl,
    });

    // Record the pending OAuth attempt so the callback can verify context.
    await prisma.paymentIntegration.upsert({
      where: { brandId_provider: { brandId, provider: "PAYPAL" } },
      update: {
        paypalFlow: "OAUTH",
        paypalOnboardingComplete: false,
        lastError: null,
      },
      create: {
        brandId,
        provider: "PAYPAL",
        status: "PENDING",
        paypalFlow: "OAUTH",
        paypalOnboardingComplete: false,
      },
    });

    // We don't log userId / email here — only the opaque referral ID.
    console.info(
      `[paypal-oauth] Started partner referral ${partnerReferralId} for user ${userId}`,
    );

    return NextResponse.json({ actionUrl, partnerReferralId });
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Failed to start PayPal onboarding";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

function resolveBaseUrl(req: NextRequest): string {
  const fromEnv = process.env.NEXTAUTH_URL;
  if (fromEnv) return fromEnv.replace(/\/$/, "");
  // Fall back to the request origin.
  return new URL(req.url).origin;
}
