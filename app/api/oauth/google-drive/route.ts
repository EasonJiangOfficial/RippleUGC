/**
 * GET /api/oauth/google-drive?campaignId=xxx
 * Initiates Google OAuth to grant Drive read-only access for a campaign.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireProUser } from "@/lib/plan";
import { storeOAuthNonce } from "@/lib/oauth-state";
import crypto from "crypto";

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";

export async function GET(req: NextRequest) {
  // Connecting a Drive account is only useful for the Pro-only batch/auto-import
  // suite — gate the OAuth entry point Pro so Free users can't even start it.
  const { userId, error } = await requireProUser();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const campaignId = searchParams.get("campaignId") ?? "";

  if (!campaignId) {
    return NextResponse.json(
      { error: "campaignId is required" },
      { status: 400 },
    );
  }

  // Generate nonce and store in Redis for CSRF verification on callback
  const nonce = crypto.randomUUID();
  await storeOAuthNonce(userId!, nonce);
  const state = `${nonce}:${campaignId}`;

  const redirectUri = `${process.env.NEXTAUTH_URL}/api/oauth/google-drive/callback`;
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID!,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "https://www.googleapis.com/auth/drive.readonly",
    access_type: "offline",
    prompt: "consent",
    state,
  });

  const fullUrl = `${GOOGLE_AUTH_URL}?${params.toString()}`;
  return NextResponse.redirect(fullUrl);
}
