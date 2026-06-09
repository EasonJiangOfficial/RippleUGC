/**
 * GET /api/oauth/post-for-me/callback
 *
 * Post for Me's hosted OAuth (app.postforme.dev) finishes the platform
 * auth then redirects the browser here. On a PFM Quickstart project this
 * is the static dashboard "Project Redirect URL" and carries NO query
 * params — platform + campaign come from the `pfm_return` cookie set at
 * OAuth-start time.
 *
 * Binding: we reconcile ALL of the user's PFM accounts via the shared
 * `reconcilePfmAccounts` helper. We deliberately do NOT try to single out
 * "the account just connected" — PFM's list has no reliable recency
 * signal, and the old `findRecentSocialAccount` (lexicographic sort of
 * random `spc_*` ids) bound the wrong account, hijacking an existing
 * account's campaign + username.
 */
import { NextRequest } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { popupCloseOrRedirect } from "@/lib/oauth-callback";
import { readPfmReturnCookie } from "@/lib/oauth-pfm-return";
import { reconcilePfmAccounts } from "@/lib/providers/pfm-reconcile";
import type { Platform } from "@prisma/client";

const VALID_PLATFORMS: Platform[] = [
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
  "FACEBOOK",
];

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  // Quickstart redirect carries no query params — platform + campaign come
  // from the pfm_return cookie. Query params still win if present.
  const cookie = readPfmReturnCookie(req);
  const platformParam = (searchParams.get("platform")?.toUpperCase() as
    | Platform
    | undefined) ?? cookie?.platform;
  const campaignIdRaw =
    searchParams.get("campaignId") || cookie?.campaignId || null;
  const returnUrlBase = searchParams.get("returnUrl") || "/accounts";
  const nextAuthUrl = process.env.NEXTAUTH_URL?.replace(/\/+$/, "") ?? "";

  const platformSlug =
    platformParam && VALID_PLATFORMS.includes(platformParam)
      ? platformParam.toLowerCase()
      : "post_for_me";

  try {
    // Verify the campaign belongs to this user before attaching anything —
    // defense against a tampered cookie/param pointing at someone else's
    // campaign.
    let attachCampaignId: string | null = null;
    if (campaignIdRaw) {
      const camp = await prisma.campaign.findFirst({
        where: { id: campaignIdRaw, userId: userId! },
        select: { id: true },
      });
      attachCampaignId = camp?.id ?? null;
    }

    // Reconcile EVERY PFM account — upsert by user_id, adopt-only
    // campaignId, conflict-guarded. Pass the just-connected platform so a
    // newly-connected account on it wins the campaign slot over an older one
    // (fixes: a multi-account user picks a different account in PFM's chooser
    // but stays bound to their previous account on this campaign).
    await reconcilePfmAccounts({
      userId: userId!,
      attachCampaignId,
      connectedPlatform: platformParam ?? null,
    });

    const successPath = attachCampaignId
      ? `/campaigns/${attachCampaignId}?success=${platformSlug}`
      : `${returnUrlBase}?success=${platformSlug}`;
    // Signal the opener with the CANONICAL platform slug (instagram/tiktok/
    // youtube) — NOT the provider name. The opener's onOAuthComplete runs
    // normalisePlatform() on this value; "post-for-me" normalises to null, so
    // runConnectPolling() no-ops on the platform guard and the "Connecting
    // account…" spinner hangs forever (it never reconciles or refetches). This
    // was the root cause of the stuck-connect bug on every PFM connect.
    return popupCloseOrRedirect(
      req,
      `${nextAuthUrl}${successPath}`,
      platformSlug,
      true,
    );
  } catch (err: unknown) {
    console.error(
      "[post-for-me/callback] error:",
      err instanceof Error ? err.message : err,
    );
    return popupCloseOrRedirect(
      req,
      `${nextAuthUrl}/accounts?error=post_for_me_failed`,
      platformSlug,
      false,
    );
  }
}
