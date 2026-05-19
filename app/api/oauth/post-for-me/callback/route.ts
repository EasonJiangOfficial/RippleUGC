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
import {
  findRecentSocialAccount,
  postForMeProvider,
} from "@/lib/providers/post-for-me";
import type { Platform } from "@prisma/client";

const VALID_PLATFORMS: Platform[] = ["INSTAGRAM", "TIKTOK"];

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const platformParam = searchParams.get("platform")?.toUpperCase() as
    | Platform
    | undefined;
  const campaignId = searchParams.get("campaignId") || null;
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

    const account = await prisma.connectedAccount.upsert({
      where: {
        userId_platform_platformUserId: {
          userId: userId!,
          platform: platformParam,
          // sa.id is unique within Post for Me; use it as platformUserId
          // for the POST_FOR_ME provider so the existing
          // @@unique([userId, platform, platformUserId]) constraint stays
          // intact (we don't have a real IG/TT user ID here).
          platformUserId: sa.id,
        },
      },
      create: {
        userId: userId!,
        platform: platformParam,
        platformUserId: sa.id,
        provider: "POST_FOR_ME",
        providerAccountId: sa.id,
        username: sa.username ?? sa.display_name ?? sa.id.slice(0, 16),
        displayName: sa.display_name ?? null,
        profilePictureUrl: sa.profile_picture_url ?? null,
        accessToken: placeholderToken,
        refreshToken: null,
        tokenExpiresAt: sa.access_token_expires_at
          ? new Date(sa.access_token_expires_at)
          : null,
        ...(campaignId ? { campaignId } : {}),
      },
      update: {
        provider: "POST_FOR_ME",
        providerAccountId: sa.id,
        username: sa.username ?? sa.display_name ?? sa.id.slice(0, 16),
        displayName: sa.display_name ?? null,
        profilePictureUrl: sa.profile_picture_url ?? null,
        accessToken: placeholderToken,
        tokenExpiresAt: sa.access_token_expires_at
          ? new Date(sa.access_token_expires_at)
          : null,
        disconnectedAt: null,
        campaignId: campaignId ?? undefined,
      },
    });

    // Background: pull the existing feed so the user sees their posts on
    // the next dashboard load.
    after(async () => {
      try {
        await postForMeProvider.syncPosts(account, { force: true });
      } catch (err) {
        console.error(
          "[post-for-me/callback] initial sync failed:",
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
