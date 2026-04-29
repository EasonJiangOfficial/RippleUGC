/**
 * GET /api/oauth/instagram/debug
 *
 * Returns the exact OAuth init URL + redirect_uri that the live deployment
 * will generate — without requiring a session. Use this to debug
 * "Invalid redirect_uri" errors by comparing the returned redirect_uri to
 * what's registered in the Meta App Dashboard.
 *
 * No secrets are returned.
 *
 * Pretty-print:  https://rippleugc.com/api/oauth/instagram/debug
 */
import { NextResponse } from "next/server";

const IG_AUTH_URL = "https://www.instagram.com/oauth/authorize";
const SCOPES = [
  "instagram_business_basic",
  "instagram_business_content_publish",
  "instagram_business_manage_insights",
].join(",");

export async function GET(): Promise<NextResponse> {
  const appId = process.env.INSTAGRAM_APP_ID?.trim() ?? null;
  const nextAuthUrl = process.env.NEXTAUTH_URL?.trim() ?? null;

  const baseUrl = nextAuthUrl?.replace(/\/+$/, "") ?? null;
  const redirectUri = baseUrl
    ? `${baseUrl}/api/oauth/instagram/callback`
    : null;

  const exampleAuthUrl =
    appId && redirectUri
      ? `${IG_AUTH_URL}?${new URLSearchParams({
          client_id: appId,
          redirect_uri: redirectUri,
          response_type: "code",
          scope: SCOPES,
          state: "DEBUG_NONCE",
        }).toString()}`
      : null;

  return NextResponse.json(
    {
      env: {
        INSTAGRAM_APP_ID_present: Boolean(appId),
        INSTAGRAM_APP_ID_format_valid:
          appId !== null && /^\d{10,20}$/.test(appId),
        INSTAGRAM_APP_ID_first_4_chars: appId?.slice(0, 4) ?? null,
        NEXTAUTH_URL: nextAuthUrl,
        NEXTAUTH_URL_has_trailing_slash:
          nextAuthUrl !== null && nextAuthUrl !== nextAuthUrl.replace(/\/+$/, ""),
      },
      generated: {
        redirect_uri_sent_to_meta: redirectUri,
        full_oauth_url: exampleAuthUrl,
      },
      checklist: [
        "Does redirect_uri_sent_to_meta EXACTLY match the URI registered in Meta App Dashboard? (case-sensitive, trailing-slash sensitive)",
        "Did you register it under 'Instagram > API setup with Instagram login > Business login > OAuth redirect URIs' — NOT under 'API setup with Facebook login'?",
        "Does INSTAGRAM_APP_ID_first_4_chars match the App ID at the top of your Meta App Dashboard?",
        "If NEXTAUTH_URL_has_trailing_slash is true — fix the env var (we strip it in code, but worth fixing).",
      ],
    },
    { status: 200 },
  );
}
