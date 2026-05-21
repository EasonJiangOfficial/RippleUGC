/**
 * GET /api/oauth/post-for-me/callback
 *
 * Post for Me's hosted OAuth (app.postforme.dev) finishes the platform
 * auth then redirects here with `platform=&uid=&campaignId=&returnUrl=` in
 * the query string (we set these via `redirect_url_override` in the
 * auth-url request). We then:
 *   1. Resolve the freshly-connected SocialAccount via Post for Me's API
 *      (lookup by external_id + platform).
 *   2. Upsert a ConnectedAccount row pointing at it (provider=POST_FOR_ME,
 *      providerAccountId=sa_*).
 *   3. Kick off a feed sync via `after()` so the user sees their existing
 *      posts on returning to /accounts.
 */
import { NextRequest, after } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encrypt";
import { popupCloseOrRedirect } from "@/lib/oauth-callback";
import { readPfmReturnCookie } from "@/lib/oauth-pfm-return";
import {
  findRecentSocialAccount,
  postForMeProvider,
} from "@/lib/providers/post-for-me";
import { matchQueue } from "@/lib/queue";
import { migrateLinksAfterReconnect } from "@/lib/matching/migrate-links";
import type { Platform } from "@prisma/client";

const VALID_PLATFORMS: Platform[] = ["INSTAGRAM", "TIKTOK"];

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  // On a PFM Quickstart project the dashboard's static Project Redirect
  // URL carries NO query params, so platform + campaign come from the
  // `pfm_return` cookie set at OAuth-start time. Query params still take
  // precedence if present (non-Quickstart / future-proofing).
  const cookie = readPfmReturnCookie(req);
  const platformParam = (searchParams.get("platform")?.toUpperCase() as
    | Platform
    | undefined) ?? cookie?.platform;
  const campaignId =
    searchParams.get("campaignId") || cookie?.campaignId || null;
  const returnUrlBase = searchParams.get("returnUrl") || "/accounts";
  const nextAuthUrl = process.env.NEXTAUTH_URL?.replace(/\/+$/, "") ?? "";

  if (!platformParam || !VALID_PLATFORMS.includes(platformParam)) {
    return popupCloseOrRedirect(
      `${nextAuthUrl}/accounts?error=invalid_platform`,
      "post-for-me",
      false,
    );
  }

  try {
    const sa = await findRecentSocialAccount(userId!, platformParam);
    if (!sa) {
      console.error(
        "[post-for-me/callback] No social account returned by Post for Me",
        { userId, platform: platformParam },
      );
      return popupCloseOrRedirect(
        `${nextAuthUrl}/accounts?error=post_for_me_no_account`,
        "post-for-me",
        false,
      );
    }

    // Post for Me holds the IG/TT access token internally — we don't get
    // it back. Encrypt the API key reference (or a marker) so the schema
    // contract (`accessToken: String @db.Text`) is honored. Decryption
    // never happens for POST_FOR_ME accounts (their provider methods don't
    // touch accessToken), but encrypting a placeholder keeps the column
    // semantics consistent across providers.
    const placeholderToken = encrypt(`pfm:${sa.id}`);

    // Use PFM's `user_id` (the platform's IG/TT user ID) as our
    // platformUserId so the row stays meaningful — `sa.id` (the PFM
    // handle) goes in `providerAccountId`. Falls back to sa.id only if
    // PFM didn't return user_id (shouldn't happen per spec, but be safe).
    const platformUserId = sa.user_id ?? sa.id;

    const account = await prisma.connectedAccount.upsert({
      where: {
        userId_platform_platformUserId: {
          userId: userId!,
          platform: platformParam,
          platformUserId,
        },
      },
      // For POST_FOR_ME accounts, tokenExpiresAt is intentionally null:
      // PFM auto-refreshes the underlying IG/TikTok token transparently
      // (TikTok access tokens expire in 24h but get refreshed without
      // user action). Storing PFM's `access_token_expires_at` here would
      // make freshly-connected accounts appear "expired" in our UI
      // within hours even though they're fully functional.
      create: {
        userId: userId!,
        platform: platformParam,
        platformUserId,
        provider: "POST_FOR_ME",
        providerAccountId: sa.id,
        username: sa.username ?? sa.id.slice(0, 16),
        profilePictureUrl: sa.profile_photo_url ?? null,
        accessToken: placeholderToken,
        refreshToken: null,
        tokenExpiresAt: null,
        ...(campaignId ? { campaignId } : {}),
      },
      update: {
        provider: "POST_FOR_ME",
        providerAccountId: sa.id,
        username: sa.username ?? sa.id.slice(0, 16),
        profilePictureUrl: sa.profile_photo_url ?? null,
        accessToken: placeholderToken,
        tokenExpiresAt: null,
        disconnectedAt: null,
        campaignId: campaignId ?? undefined,
      },
    });

    // Background: pull the existing feed, then trigger the cross-platform
    // video-matching pipeline so the same video posted to IG + TikTok gets
    // grouped into one UnifiedVideo (otherwise dashboards double-count).
    // Mirror the direct OAuth callback flow: sync → migrate-links → enqueue
    // match-after-oauth, which runs generateHashes + matchByHash +
    // linkFromScheduledPosts on the worker.
    after(async () => {
      try {
        await postForMeProvider.syncPosts(account, { force: true });
        await migrateLinksAfterReconnect(userId!, account.id);
        await matchQueue.add(
          "match-after-oauth",
          { userId: userId! },
          { jobId: `match-oauth-${userId}-${Date.now()}` },
        );
      } catch (err) {
        console.error(
          "[post-for-me/callback] initial sync or match trigger failed:",
          err instanceof Error ? err.message : String(err),
        );
      }
    });

    const successPath = campaignId
      ? `/campaigns/${campaignId}?success=${platformParam.toLowerCase()}`
      : `${returnUrlBase}?success=${platformParam.toLowerCase()}`;
    return popupCloseOrRedirect(
      `${nextAuthUrl}${successPath}`,
      "post-for-me",
      true,
    );
  } catch (err: unknown) {
    console.error(
      "[post-for-me/callback] error:",
      err instanceof Error ? err.message : err,
    );
    return popupCloseOrRedirect(
      `${nextAuthUrl}/accounts?error=post_for_me_failed`,
      "post-for-me",
      false,
    );
  }
}
