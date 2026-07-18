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
import { getPfmLinkedAccount } from "@/lib/oauth-pfm-pending-attach";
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

  // Route FAILURES back to the SAME destination a success would (the validated
  // returnUrlBase), preserving the error code — so a same-tab (mobile /
  // popup-blocked) join-wizard connect that fails lands back IN the wizard to
  // retry instead of being ejected to /accounts (P2-2). returnUrlBase is the
  // cookie's allow-listed wizard path when present, else the default /accounts,
  // so non-wizard connects are byte-identical to before. The error code is a
  // fixed slug (no user input), so simple concatenation is safe.
  const failSep = returnUrlBase.includes("?") ? "&" : "?";
  const failUrl = (code: string): string =>
    `${nextAuthUrl}${returnUrlBase}${failSep}error=${code}`;

  try {
    if (isExplicitFailure) {
      console.warn(
        "[post-for-me/callback] PFM reported OAuth failure",
        providerError ? { error: providerError } : undefined,
      );
      const failRes = popupCloseOrRedirect(
        req,
        failUrl("post_for_me_failed"),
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

    // S4 — Quickstart bound-elsewhere gap. PFM Quickstart redirects carry NO
    // accountIds, so `providerAccountIds` is empty here and the reconcile runs
    // UNSCOPED → `reconnectIdentityConfirmed` stays false → the #888 scope
    // fence suppresses the case-(c) "actively bound to a DIFFERENT campaign"
    // outcome, and an account bound elsewhere spins forever with no card/toast.
    // Recover the just-connected identity server-side from the webhook-recorded
    // marker (keyed by the AUTHENTICATED userId + platform — never client
    // input, never widened past the single derived account) and scope the
    // reconcile to exactly it. Absent/expired marker → stays unscoped (today's
    // behaviour; no false positive). Only kicks in when PFM gave us no ids.
    let scopedAccountIds = providerAccountIds;
    // Whether the scope came from the DERIVED webhook marker (not PFM's
    // redirect). The marker is keyed only by userId+platform and last-writer-
    // wins, so for a multi-account creator it can be STALE (point at a
    // different, or a now-removed, account than the one this callback just
    // walked through OAuth). It's trustworthy enough to OPPORTUNISTICALLY
    // surface a bound_elsewhere, but it must never be allowed to BLOCK an
    // otherwise-successful connect — see the fail-safe below. PFM-supplied ids
    // stay authoritative (usedDerivedMarker false), so the #844 wrong-platform
    // signal is preserved for them.
    let usedDerivedMarker = false;
    if (scopedAccountIds.length === 0 && platformParam) {
      const linked = await getPfmLinkedAccount(userId!, platformParam);
      if (linked) {
        scopedAccountIds = [linked];
        usedDerivedMarker = true;
      }
    }

    let result = await reconcilePfmAccounts({
      userId: userId!,
      attachCampaignId,
      connectedPlatform: platformParam ?? null,
      ...(scopedAccountIds.length > 0 ? { providerAccountIds: scopedAccountIds } : {}),
    });

    if (
      scopedAccountIds.length > 0 &&
      result.created.length + result.updated.length === 0
    ) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      result = await reconcilePfmAccounts({
        userId: userId!,
        attachCampaignId,
        connectedPlatform: platformParam ?? null,
        providerAccountIds: scopedAccountIds,
      });
    }

    // FAIL-SAFE for the DERIVED marker (never for PFM-supplied ids): if scoping
    // to the marker filtered the just-connected account out of the reconcile —
    // the requested platform is now absent because the marker pointed at a
    // stale/removed/wrong account — fall back to today's UNSCOPED reconcile so a
    // good connect never 500s on wrong_platform and never threads a wrong-
    // account bound_elsewhere. When the marker correctly names a present
    // just-connected account, requestedPlatformPresent is true and this no-ops,
    // so the scoped bound_elsewhere still reaches the client (S4 intact).
    if (
      usedDerivedMarker &&
      platformParam &&
      !result.requestedPlatformPresent
    ) {
      result = await reconcilePfmAccounts({
        userId: userId!,
        attachCampaignId,
        connectedPlatform: platformParam ?? null,
      });
    }

    if (platformParam && !result.requestedPlatformPresent) {
      const wrongRes = popupCloseOrRedirect(
        req,
        failUrl("wrong_platform"),
        platformSlug,
        false,
      );
      wrongRes.cookies.delete("pfm_return");
      return wrongRes;
    }

    // returnUrlBase may already carry a query string (the join wizard returns to
    // /campaigns/join?master=<id>), so join the success param with `&` in that
    // case rather than a second `?` — a malformed `…?master=x?success=…` would
    // otherwise fold `success` into the master value.
    const returnSep = returnUrlBase.includes("?") ? "&" : "?";
    const successPath = attachCampaignId
      ? `/campaigns/${attachCampaignId}?success=${platformSlug}`
      : `${returnUrlBase}${returnSep}success=${platformSlug}`;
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
      failUrl("post_for_me_failed"),
      platformSlug,
      false,
    );
    errRes.cookies.delete("pfm_return");
    return errRes;
  }
}
