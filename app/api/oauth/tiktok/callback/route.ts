/**
 * GET /api/oauth/tiktok/callback
 * Exchanges auth code for tokens, saves ConnectedAccount with optional campaignId.
 */
import { NextRequest, NextResponse } from "next/server";
import axios from "axios";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import dayjs from "dayjs";
import { encrypt } from "@/lib/encrypt";
import { syncTikTokPosts } from "@/lib/sync/tiktok-sync";
import { matchQueue } from "@/lib/queue";
import { requireDefined } from "@/lib/guards";
import { verifyOAuthNonce } from "@/lib/oauth-state";

const TIKTOK_TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/";
const TIKTOK_USER_URL = "https://open.tiktokapis.com/v2/user/info/";

function popupCloseOrRedirect(
  fallbackUrl: string,
  platform: string,
  success: boolean,
): NextResponse {
  const safeData = JSON.stringify({ type: "oauth_complete", platform, success });
  const safeFallback = JSON.stringify(fallbackUrl);
  const safeOrigin = JSON.stringify(process.env.NEXTAUTH_URL ?? "");
  const html = `<!DOCTYPE html><html><body><script>
    try {
      if (window.opener && !window.opener.closed) {
        window.opener.postMessage(${safeData}, ${safeOrigin});
        setTimeout(function() { window.close(); }, 500);
      } else {
        window.location.href = ${safeFallback};
      }
    } catch(e) {
      window.location.href = ${safeFallback};
    }
  </script><noscript><a href="${encodeURI(fallbackUrl)}">Click here to continue</a></noscript></body></html>`;

  return new NextResponse(html, {
    headers: { "Content-Type": "text/html" },
  });
}

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const errorParam = searchParams.get("error");

  // Verify OAuth state nonce to prevent CSRF
  const nonceValid = await verifyOAuthNonce(userId!, state);
  if (!nonceValid) {
    return popupCloseOrRedirect(
      `${process.env.NEXTAUTH_URL}/accounts?error=invalid_state`,
      "tiktok",
      false,
    );
  }

  // Extract campaignId from the state param (format: "nonce:campaignId" or just "nonce")
  const campaignId = state?.includes(":") ? state!.split(":").slice(1).join(":") : null;

  requireDefined(code, 'OAuth authorization code');
  requireDefined(userId, 'authenticated session');

  if (errorParam || !code) {
    return popupCloseOrRedirect(
      `${process.env.NEXTAUTH_URL}/accounts?error=tiktok_denied`,
      "tiktok",
      false,
    );
  }

  try {
    const tokenRes = await axios.post(
      TIKTOK_TOKEN_URL,
      new URLSearchParams({
        client_key: process.env.TIKTOK_CLIENT_KEY!,
        client_secret: process.env.TIKTOK_CLIENT_SECRET!,
        code,
        grant_type: "authorization_code",
        redirect_uri: `${process.env.NEXTAUTH_URL}/api/oauth/tiktok/callback`,
      }),
      { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
    );

    const { access_token, refresh_token, expires_in, open_id } = tokenRes.data;

    const userRes = await axios.get(TIKTOK_USER_URL, {
      params: { fields: "open_id,union_id,display_name,username,avatar_url" },
      headers: { Authorization: `Bearer ${access_token}` },
    });

    const username: string =
      userRes.data.data?.user?.username ?? userRes.data.data?.user?.display_name ?? "TikTok User";

    const encryptedAccessToken = encrypt(access_token);
    const encryptedRefreshToken = refresh_token ? encrypt(refresh_token) : null;

    await prisma.connectedAccount.upsert({
      where: {
        userId_platform_platformUserId: {
          userId: userId!,
          platform: "TIKTOK",
          platformUserId: open_id,
        },
      },
      create: {
        userId: userId!,
        platform: "TIKTOK",
        platformUserId: open_id,
        username: username,
        accessToken: encryptedAccessToken,
        refreshToken: encryptedRefreshToken,
        tokenExpiresAt: dayjs().add(expires_in, "second").toDate(),
        ...(campaignId ? { campaignId } : {}),
      },
      update: {
        username: username,
        accessToken: encryptedAccessToken,
        refreshToken: encryptedRefreshToken,
        tokenExpiresAt: dayjs().add(expires_in, "second").toDate(),
        ...(campaignId ? { campaignId } : {}),
      },
    });

    // Fire-and-forget initial sync of all TikTok posts
    const savedAccount = await prisma.connectedAccount.findFirst({
      where: { userId: userId!, platform: "TIKTOK", platformUserId: open_id },
    });
    if (savedAccount) {
      syncTikTokPosts(savedAccount.id, access_token)
        .then(() => {
          return matchQueue.add(
            "match-after-oauth",
            { userId: userId! },
            { jobId: `match-oauth-${userId}-${Date.now()}` }
          );
        })
        .catch((err) =>
          console.error("[tiktok/callback] Initial sync or match trigger failed:", err)
        );
    }

    const redirect = campaignId
      ? `/campaigns/${campaignId}?success=tiktok`
      : `/accounts?success=tiktok`;
    return popupCloseOrRedirect(`${process.env.NEXTAUTH_URL}${redirect}`, "tiktok", true);
  } catch (err: any) {
    const detail = err?.response?.data?.error_description
      ?? err?.response?.data?.message
      ?? err?.message
      ?? "Unknown error";
    console.error("[tiktok/callback]", detail, err?.response?.data ?? err);
    return popupCloseOrRedirect(
      `${process.env.NEXTAUTH_URL}/accounts?error=tiktok_failed`,
      "tiktok",
      false,
    );
  }
}
