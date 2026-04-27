/**
 * GET /api/oauth/youtube?campaignId=xxx
 * campaignId is optional — if provided the new account will be assigned to that campaign.
 *
 * Reuses the existing Google OAuth client (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET)
 * already configured for NextAuth + Google Drive.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { storeOAuthNonce } from "@/lib/oauth-state";
import { YOUTUBE_ENABLED } from "@/lib/feature-flags";
import crypto from "crypto";

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  if (!YOUTUBE_ENABLED) {
    return NextResponse.redirect(
      `${process.env.NEXTAUTH_URL}/accounts?error=youtube_coming_soon`,
    );
  }

  const { searchParams } = new URL(req.url);
  const campaignId = searchParams.get("campaignId") ?? "";

  // Generate nonce and store in Redis for CSRF verification on callback
  const nonce = crypto.randomUUID();
  await storeOAuthNonce(userId!, nonce);
  const state = campaignId ? `${nonce}:${campaignId}` : nonce;

  const redirectUri = `${process.env.NEXTAUTH_URL}/api/oauth/youtube/callback`;
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID!,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: [
      "https://www.googleapis.com/auth/youtube.upload",
      "https://www.googleapis.com/auth/youtube.readonly",
    ].join(" "),
    // access_type=offline + prompt=consent guarantees a refresh_token on every connect
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });

  return NextResponse.redirect(`${GOOGLE_AUTH_URL}?${params.toString()}`);
}
