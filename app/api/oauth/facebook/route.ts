/**
 * GET /api/oauth/facebook?campaignId=xxx
 *
 * Initiates the Facebook Login for Business OAuth flow (Graph API path).
 * This replaces the legacy Instagram Login API flow — it redirects the user
 * to Meta's OAuth dialog with the IG_API_ONBOARDING channel hint so the user
 * lands on the IG Business onboarding screens.
 *
 * `campaignId` is optional — if provided the new account will be assigned to
 * that campaign on completion.
 *
 * See docs/META_API_REFERENCE_2026.md section 1.
 */
import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { requireSession } from "@/lib/session";
import { storeOAuthNonce } from "@/lib/oauth-state";

const FB_AUTH_URL = "https://www.facebook.com/v25.0/dialog/oauth";

const SCOPES = [
  "instagram_business_basic",
  "instagram_business_content_publish",
  "instagram_business_manage_insights",
  "pages_show_list",
  "business_management",
  "public_profile",
  "pages_read_engagement",
].join(",");

const EXTRAS_PAYLOAD = JSON.stringify({ setup: { channel: "IG_API_ONBOARDING" } });

export async function GET(req: NextRequest): Promise<NextResponse> {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Validate env up front so a missing INSTAGRAM_APP_ID surfaces as a clean
  // 500 here instead of bouncing the user through Facebook's "Invalid App ID"
  // popup. App IDs are 15-16 digit numbers — anything else is also wrong.
  const appId = process.env.INSTAGRAM_APP_ID?.trim();
  const nextAuthUrl = process.env.NEXTAUTH_URL?.trim();
  if (!appId || !/^\d{10,20}$/.test(appId)) {
    console.error(
      "[oauth/facebook] INSTAGRAM_APP_ID is missing or malformed (must be a numeric Meta App ID)",
    );
    return NextResponse.json(
      { error: "Server misconfigured: INSTAGRAM_APP_ID is missing or invalid" },
      { status: 500 },
    );
  }
  if (!nextAuthUrl) {
    console.error("[oauth/facebook] NEXTAUTH_URL is missing");
    return NextResponse.json(
      { error: "Server misconfigured: NEXTAUTH_URL is missing" },
      { status: 500 },
    );
  }

  const { searchParams } = new URL(req.url);
  const campaignId = searchParams.get("campaignId") ?? "";

  // Generate nonce + store in Redis for CSRF verification on callback
  const nonce = crypto.randomUUID();
  await storeOAuthNonce(userId!, nonce);
  const state = campaignId ? `${nonce}:${campaignId}` : nonce;

  const redirectUri = `${nextAuthUrl}/api/oauth/facebook/callback`;
  const params = new URLSearchParams({
    client_id: appId,
    display: "page",
    extras: EXTRAS_PAYLOAD,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: SCOPES,
    state,
  });

  const fullUrl = `${FB_AUTH_URL}?${params.toString()}`;
  return NextResponse.redirect(fullUrl);
}
