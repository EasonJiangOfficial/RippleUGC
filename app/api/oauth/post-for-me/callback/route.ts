/**
 * GET /api/oauth/post-for-me/callback
 *
 * Post for Me's hosted OAuth (app.postforme.dev) finishes the platform
 * auth then redirects the browser here. PFM may include callback params
 * such as accountIds/isSuccess; Quickstart/static redirects can still arrive
 * without our platform + campaign params, so those come from the `pfm_return`
 * cookie set at OAuth-start time.
 *
 * Binding: when PFM provides accountIds in the redirect, we reconcile only
 * those provider account IDs. If no IDs are present, we fall back to the
 * all-account external_id reconcile path used by Quickstart/webhook recovery.
 */
import { NextRequest } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { popupCloseOrRedirect } from "@/lib/oauth-callback";
import { parsePfmCallbackParams } from "@/lib/oauth-pfm-return";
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

  const {
    platformParam,
    campaignIdRaw,
    returnUrlBase,
    providerAccountIds,
    isExplicitFailure,
    providerError,
  } = parsePfmCallbackParams(req, VALID_PLATFORMS);
  const nextAuthUrl = process.env.NEXTAUTH_URL?.replace(/\/+$/, "") ?? "";

  const platformSlug =
    platformParam && VALID_PLATFORMS.includes(platformParam)
      ? platformParam.toLowerCase()
      : "post_for_me";

  try {
    if (isExplicitFailure) {
      console.warn(
        "[post-for-me/callback] PFM reported OAuth failure",
        providerError ? { error: providerError } : undefined,
      );
      const failRes = popupCloseOrRedirect(
        req,
        `${nextAuthUrl}/accounts?error=post_for_me_failed`,
        platformSlug,
        false,
      );
      failRes.cookies.delete("pfm_return");
      return failRes;
    }

    let attachCampaignId: string | null = null;
    if (campaignIdRaw) {
      const camp = await prisma.campaign.findFirst({
        where: { id: campaignIdRaw, userId: userId! },
        select: { id: true },
      });
      attachCampaignId = camp?.id ?? null;
    }

    let result = await reconcilePfmAccounts({
      userId: userId!,
      attachCampaignId,
      connectedPlatform: platformParam ?? null,
      ...(providerAccountIds.length > 0 ? { providerAccountIds } : {}),
    });

    if (
      providerAccountIds.length > 0 &&
      result.created.length + result.updated.length === 0
    ) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      result = await reconcilePfmAccounts({
        userId: userId!,
        attachCampaignId,
        connectedPlatform: platformParam ?? null,
        providerAccountIds,
      });
    }

    if (platformParam && !result.requestedPlatformPresent) {
      return popupCloseOrRedirect(
        req,
        `${nextAuthUrl}/accounts?error=wrong_platform`,
        platformSlug,
        false,
      );
    }

    const successPath = attachCampaignId
      ? `/campaigns/${attachCampaignId}?success=${platformSlug}`
      : `${returnUrlBase}?success=${platformSlug}`;
    // Thread the authoritative server-side reconcile's "couldn't attach"
    // outcomes to the opener. The slot_occupied case is non-idempotent (it
    // also orphaned the row), so the client's later poll can't re-derive it —
    // this signal is the only channel that carries it. `?? []` guards older
    // reconcile results that predate the field.
    const res = popupCloseOrRedirect(
      req,
      `${nextAuthUrl}${successPath}`,
      platformSlug,
      true,
      result.boundElsewhere ?? [],
    );
    res.cookies.delete("pfm_return");
    return res;
  } catch (err: unknown) {
    console.error(
      "[post-for-me/callback] error:",
      err instanceof Error ? err.message : err,
    );
    const errRes = popupCloseOrRedirect(
      req,
      `${nextAuthUrl}/accounts?error=post_for_me_failed`,
      platformSlug,
      false,
    );
    errRes.cookies.delete("pfm_return");
    return errRes;
  }
}
