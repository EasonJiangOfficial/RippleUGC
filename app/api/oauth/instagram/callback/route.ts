/**
 * GET /api/oauth/instagram/callback
 * Instagram Login API (instagram.com/oauth) — works with Business & Creator accounts.
 * Exchanges code for long-lived token and saves ConnectedAccount.
 */
import { NextRequest } from "next/server";
import axios, { isAxiosError } from "axios";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import dayjs from "dayjs";
import { encrypt } from "@/lib/encrypt";
import { syncInstagramPosts } from "@/lib/sync/instagram-sync";
import { matchQueue } from "@/lib/queue";
import { migrateLinksAfterReconnect } from "@/lib/matching/migrate-links";
import { requireDefined } from "@/lib/guards";
import { verifyOAuthNonce } from "@/lib/oauth-state";
import { popupCloseOrRedirect } from "@/lib/oauth-callback";
import { syncBrandInspirationForCreator } from "@/lib/brand-inspiration";

const IG_TOKEN_URL = "https://api.instagram.com/oauth/access_token";
const IG_GRAPH = "https://graph.instagram.com";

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
      "instagram",
      false,
    );
  }

  // Extract campaignId from the state param (format: "nonce:campaignId" or just "nonce")
  const campaignId = state?.includes(":") ? state!.split(":").slice(1).join(":") : null;

  if (errorParam || !code) {
    console.error("[instagram/callback] Denied or no code. errorParam:", errorParam);
    return popupCloseOrRedirect(
      `${process.env.NEXTAUTH_URL}/accounts?error=instagram_denied`,
      "instagram",
      false,
    );
  }

  requireDefined(code, 'OAuth authorization code');
  requireDefined(userId, 'authenticated session');

  try {
    // Step 1: Exchange code for short-lived token
    const tokenForm = new URLSearchParams({
      client_id: process.env.INSTAGRAM_APP_ID!,
      client_secret: process.env.INSTAGRAM_APP_SECRET!,
      grant_type: "authorization_code",
      redirect_uri: `${process.env.NEXTAUTH_URL}/api/oauth/instagram/callback`,
      code,
    });

    const shortRes = await axios.post(IG_TOKEN_URL, tokenForm.toString(), {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
    const shortToken: string = shortRes.data.access_token;
    const igUserId: string = String(shortRes.data.user_id);

    // Step 2: Exchange for long-lived token (60 days)
    const longRes = await axios.get(`${IG_GRAPH}/access_token`, {
      params: {
        grant_type: "ig_exchange_token",
        client_secret: process.env.INSTAGRAM_APP_SECRET!,
        access_token: shortToken,
      },
    });
    const longToken: string = longRes.data.access_token;
    const expiresIn: number = longRes.data.expires_in;

    // Step 3: Get Instagram username and Graph API user ID (for publishing)
    const userRes = await axios.get(`${IG_GRAPH}/me`, {
      params: { fields: "id,username,user_id", access_token: longToken },
    });
    const username: string = userRes.data.username;
    // user_id is the Facebook Graph API IG Business Account ID — required for content publishing
    // id is the Instagram Login API ID — only works for reading, not publishing
    const graphApiUserId: string = userRes.data.user_id ?? igUserId;

    const encryptedToken = encrypt(longToken);

    // Try to find existing account by either the old loginApiId or the new graphApiUserId
    const existingAccount = await prisma.connectedAccount.findFirst({
      where: {
        userId: userId!,
        platform: "INSTAGRAM",
        platformUserId: { in: [igUserId, graphApiUserId] },
      },
    });

    if (existingAccount) {
      // Reactivate if soft-deleted, update tokens
      await prisma.connectedAccount.update({
        where: { id: existingAccount.id },
        data: {
          platformUserId: graphApiUserId,
          username,
          accessToken: encryptedToken,
          tokenExpiresAt: dayjs().add(expiresIn, "second").toDate(),
          disconnectedAt: null,
          ...(campaignId ? { campaignId } : {}),
        },
      });
    } else {
      await prisma.connectedAccount.create({
        data: {
          userId: userId!,
          platform: "INSTAGRAM",
          platformUserId: graphApiUserId,
          username,
          accessToken: encryptedToken,
          tokenExpiresAt: dayjs().add(expiresIn, "second").toDate(),
          ...(campaignId ? { campaignId } : {}),
        },
      });
    }

    // Fire-and-forget initial sync of all Instagram posts
    const savedAccount = await prisma.connectedAccount.findFirst({
      where: { userId: userId!, platform: "INSTAGRAM", platformUserId: graphApiUserId },
    });
    if (savedAccount) {
      syncInstagramPosts(savedAccount.id, graphApiUserId, longToken)
        .then(() => migrateLinksAfterReconnect(userId!, savedAccount.id))
        .then(() => {
          // Trigger thumbnail matching after sync to deduplicate cross-platform videos
          return matchQueue.add(
            "match-after-oauth",
            { userId: userId! },
            { jobId: `match-oauth-${userId}-${Date.now()}` }
          );
        })
        .catch((err) =>
          console.error("[instagram/callback] Initial sync or match trigger failed:", err)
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
          console.error("[instagram/callback] Brand inspiration sync failed:", err),
        );
    }

    const redirect = campaignId
      ? `/campaigns/${campaignId}?success=instagram`
      : `/accounts?success=instagram`;
    // If opened in a popup, close it and notify the opener; otherwise redirect normally
    return popupCloseOrRedirect(`${process.env.NEXTAUTH_URL}${redirect}`, "instagram", true);
  } catch (err: unknown) {
    const axErr = isAxiosError(err) ? err : null;
    const detail = axErr?.response?.data?.error_message
      ?? axErr?.response?.data?.error?.message
      ?? (err instanceof Error ? err.message : "Unknown error");
    const status = axErr?.response?.status ?? "unknown";
    const step = axErr?.config?.url?.includes("oauth/access_token")
      ? "token_exchange"
      : axErr?.config?.url?.includes("ig_exchange_token") || axErr?.config?.url?.includes("/access_token")
      ? "long_lived_token"
      : axErr?.config?.url?.includes("/me")
      ? "fetch_profile"
      : "unknown_step";
    const safeParams = { ...axErr?.config?.params };
    delete safeParams.client_secret;
    delete safeParams.access_token;
    console.error(`[instagram/callback] OAuth error — step: ${step}, HTTP ${status}, detail: ${detail}`);
    console.error(`[instagram/callback] Request URL:`, axErr?.config?.url);
    console.error(`[instagram/callback] Request params (sanitized):`, JSON.stringify(safeParams));
    return popupCloseOrRedirect(
      `${process.env.NEXTAUTH_URL}/accounts?error=instagram_failed`,
      "instagram",
      false,
    );
  }
}
