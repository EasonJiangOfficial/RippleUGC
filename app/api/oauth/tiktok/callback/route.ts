/**
 * GET /api/oauth/tiktok/callback
 * Exchanges auth code for tokens, saves ConnectedAccount with optional campaignId.
 */
import { NextRequest } from "next/server";
import axios, { isAxiosError } from "axios";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import dayjs from "dayjs";
import { encrypt } from "@/lib/encrypt";
import { syncTikTokPosts } from "@/lib/sync/tiktok-sync";
import { matchQueue } from "@/lib/queue";
import { migrateLinksAfterReconnect } from "@/lib/matching/migrate-links";
import { requireDefined } from "@/lib/guards";
import { verifyOAuthNonce, consumePkceVerifier } from "@/lib/oauth-state";
import { popupCloseOrRedirect } from "@/lib/oauth-callback";
import { syncBrandInspirationForCreator } from "@/lib/brand-inspiration";

const TIKTOK_TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/";
const TIKTOK_USER_URL = "https://open.tiktokapis.com/v2/user/info/";

export async function GET(req: NextRequest) {
  // TikTok domain verification — serve verification token when no OAuth params present
  const { searchParams } = new URL(req.url);
  if (!searchParams.get("code") && !searchParams.get("error")) {
    return new Response(
      "tiktok-developers-site-verification=Dy8e04aDLfou5IMrfuZrNLAXUU4mCZCi",
      { headers: { "Content-Type": "text/plain" } }
    );
  }

  const { userId, error } = await requireSession();
  if (error) return error;

  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const errorParam = searchParams.get("error");

  // Verify OAuth state nonce to prevent CSRF
  const nonceValid = await verifyOAuthNonce(userId!, state);
  console.log("[tiktok/callback] nonceValid:", nonceValid, "state:", state, "userId:", userId);
  if (!nonceValid) {
    return popupCloseOrRedirect(
      `${process.env.NEXTAUTH_URL}/accounts?error=invalid_state`,
      "tiktok",
      false,
    );
  }

  // Extract campaignId from the state param (format: "nonce:campaignId" or just "nonce")
  const campaignId = state?.includes(":") ? state!.split(":").slice(1).join(":") : null;
  console.log("[tiktok/callback] campaignId:", campaignId);

  if (errorParam || !code) {
    return popupCloseOrRedirect(
      `${process.env.NEXTAUTH_URL}/accounts?error=tiktok_denied`,
      "tiktok",
      false,
    );
  }

  requireDefined(code, 'OAuth authorization code');
  requireDefined(userId, 'authenticated session');

  try {
    // Retrieve the PKCE code_verifier stored during OAuth initiation
    const codeVerifier = await consumePkceVerifier(userId!);

    const tokenParams: Record<string, string> = {
      client_key: process.env.TIKTOK_CLIENT_KEY!,
      client_secret: process.env.TIKTOK_CLIENT_SECRET!,
      code,
      grant_type: "authorization_code",
      redirect_uri: `${process.env.NEXTAUTH_URL}/api/oauth/tiktok/callback`,
    };
    if (codeVerifier) tokenParams.code_verifier = codeVerifier;

    const tokenRes = await axios.post(
      TIKTOK_TOKEN_URL,
      new URLSearchParams(tokenParams),
      { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
    );

    const { access_token, refresh_token, expires_in, open_id } = tokenRes.data;

    const userRes = await axios.get(TIKTOK_USER_URL, {
      params: { fields: "open_id,display_name,avatar_url" },
      headers: { Authorization: `Bearer ${access_token}` },
    });

    const username: string =
      userRes.data.data?.user?.display_name ?? "TikTok User";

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
        disconnectedAt: null,
        campaignId: campaignId ?? undefined,
      },
    });

    // Fire-and-forget initial sync of all TikTok posts
    const savedAccount = await prisma.connectedAccount.findFirst({
      where: { userId: userId!, platform: "TIKTOK", platformUserId: open_id },
    });
    if (savedAccount) {
      syncTikTokPosts(savedAccount.id, access_token)
        .then(() => migrateLinksAfterReconnect(userId!, savedAccount.id))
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

      // Propagate the newly-connected account to every brand this creator
      // belongs to (fire-and-forget; never block OAuth success).
      prisma.brandMembership
        .findMany({
          where: { creatorId: userId! },
          select: { brandId: true },
        })
        .then((memberships) =>
          Promise.all(
            memberships.map((m) =>
              syncBrandInspirationForCreator(m.brandId, userId!),
            ),
          ),
        )
        .catch((err) =>
          console.error("[tiktok/callback] Brand inspiration sync failed:", err),
        );
    }

    const redirect = campaignId
      ? `/campaigns/${campaignId}?success=tiktok`
      : `/accounts?success=tiktok`;
    return popupCloseOrRedirect(`${process.env.NEXTAUTH_URL}${redirect}`, "tiktok", true);
  } catch (err: unknown) {
    const axErr = isAxiosError(err) ? err : null;
    const detail = axErr?.response?.data?.error_description
      ?? axErr?.response?.data?.message
      ?? (err instanceof Error ? err.message : "Unknown error");
    console.error("[tiktok/callback]", detail, axErr?.response?.data ?? err);
    return popupCloseOrRedirect(
      `${process.env.NEXTAUTH_URL}/accounts?error=tiktok_failed`,
      "tiktok",
      false,
    );
  }
}
