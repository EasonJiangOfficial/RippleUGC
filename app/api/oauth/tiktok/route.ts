/**
 * GET /api/oauth/tiktok?campaignId=xxx
 * campaignId is optional — if provided the new account will be assigned to that campaign.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { storeOAuthNonce, storePkceVerifier } from "@/lib/oauth-state";
import crypto from "crypto";

const TIKTOK_AUTH_URL = "https://www.tiktok.com/v2/auth/authorize/";

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const campaignId = searchParams.get("campaignId") ?? "";

  // Generate nonce and store in Redis for CSRF verification on callback
  const nonce = crypto.randomUUID();
  await storeOAuthNonce(userId!, nonce);
  const state = campaignId ? `${nonce}:${campaignId}` : nonce;

  // PKCE (required by TikTok Login Kit v2)
  const codeVerifier = crypto.randomBytes(32).toString("base64url");
  const codeChallenge = crypto
    .createHash("sha256")
    .update(codeVerifier)
    .digest("base64url");
  await storePkceVerifier(userId!, codeVerifier);

  const params = new URLSearchParams({
    client_key: process.env.TIKTOK_CLIENT_KEY!,
    // Only request scopes that have production approval. Adding unapproved
    // scopes (user.info.profile, user.info.stats) makes OAuth fail with
    // `non_sandbox_target` for any user that isn't a registered Sandbox
    // tester — we hit this when we tried to also pull the @handle and
    // follower count. Until those two scopes are separately approved by
    // TikTok, we live without them: user.info.basic still gives us the
    // display name and avatar, which is enough for the account card.
    scope: "user.info.basic,video.list,video.publish,video.upload",
    response_type: "code",
    redirect_uri: `${process.env.NEXTAUTH_URL}/api/oauth/tiktok/callback`,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    // Always show the authorization page so users can pick which account to connect
    disable_auto_auth: "1",
  });

  return NextResponse.redirect(`${TIKTOK_AUTH_URL}?${params.toString()}`);
}
