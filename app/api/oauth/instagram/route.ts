/**
 * GET /api/oauth/instagram?campaignId=xxx
 *
 * Initiates the Instagram API with Instagram Login OAuth flow.
 * The route path is kept as `/facebook` for legacy reasons but the actual
 * OAuth provider is `instagram.com/oauth/authorize` — users see Instagram's
 * login UI, not Facebook's, and no FB Page is required.
 *
 * `campaignId` is optional — if provided the new account will be assigned to
 * that campaign on completion.
 *
 * Required Meta App Dashboard config (under "Instagram API" product):
 *   - OAuth redirect URI: <NEXTAUTH_URL>/api/oauth/instagram/callback
 *   - Permissions requested in App Review:
 *       instagram_business_basic
 *       instagram_business_content_publish
 *       instagram_business_manage_insights
 */
import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { requireSession } from "@/lib/session";
import { storeOAuthNonce } from "@/lib/oauth-state";

const IG_AUTH_URL = "https://www.instagram.com/oauth/authorize";

// Three-scope minimum for IG Business posting + insights.
// Page-level scopes (pages_show_list, pages_read_engagement, business_management)
// are not needed on the IG Login route — Instagram returns the IG User ID
// directly in the token exchange.
const SCOPES = [
  "instagram_business_basic",
  "instagram_business_content_publish",
  "instagram_business_manage_insights",
].join(",");

export async function GET(req: NextRequest): Promise<NextResponse> {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Validate env up front so a missing INSTAGRAM_APP_ID surfaces as a clean
  // 500 here instead of bouncing the user through Instagram's "Invalid App
  // ID" popup. App IDs are 15-16 digit numbers — anything else is also wrong.
  const appId = process.env.INSTAGRAM_APP_ID?.trim();
  const nextAuthUrl = process.env.NEXTAUTH_URL?.trim();
  if (!appId || !/^\d{10,20}$/.test(appId)) {
    console.error(
      "[oauth/instagram] INSTAGRAM_APP_ID is missing or malformed (must be a numeric Meta App ID)",
    );
    return NextResponse.json(
      { error: "Server misconfigured: INSTAGRAM_APP_ID is missing or invalid" },
      { status: 500 },
    );
  }
  if (!nextAuthUrl) {
    console.error("[oauth/instagram] NEXTAUTH_URL is missing");
    return NextResponse.json(
      { error: "Server misconfigured: NEXTAUTH_URL is missing" },
      { status: 500 },
    );
  }

  const { searchParams } = new URL(req.url);
  const campaignId = searchParams.get("campaignId") ?? "";

  const nonce = crypto.randomUUID();
  await storeOAuthNonce(userId!, nonce);
  const state = campaignId ? `${nonce}:${campaignId}` : nonce;

  // Trim trailing slash from NEXTAUTH_URL — if env has it as
  // `https://rippleugc.com/`, the redirect URI ends up `...com//api/oauth/...`
  // which Meta will reject as "Invalid redirect_uri".
  const baseUrl = nextAuthUrl.replace(/\/+$/, "");
  const redirectUri = `${baseUrl}/api/oauth/instagram/callback`;
  const params = new URLSearchParams({
    client_id: appId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: SCOPES,
    state,
    // Always show the IG login screen so users can pick which account to
    // authenticate (replaces the FB Page picker UX from the old flow). Without
    // this, IG silently auto-authenticates whichever account is already
    // logged into the browser.
    force_reauth: "true",
  });

  // Log the exact redirect_uri so a "Invalid redirect_uri" error from Meta
  // can be diagnosed by comparing to what's registered in the App Dashboard.
  // Safe to log — it's not a secret.
  console.log(
    `[oauth/instagram] redirect_uri=${redirectUri} app_id=${appId} scopes=${SCOPES}`,
  );

  return NextResponse.redirect(`${IG_AUTH_URL}?${params.toString()}`);
}
