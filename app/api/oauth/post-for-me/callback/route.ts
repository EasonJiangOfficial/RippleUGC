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
import { isAxiosError } from "axios";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { popupCloseOrRedirect, sessionExpiredResponse } from "@/lib/oauth-callback";
import { logOAuthFailure } from "@/lib/oauth-telemetry";
import {
  buildOAuthResumePath,
  readOAuthTransportCookie,
} from "@/lib/oauth-transport";
import { parsePfmCallbackParams, mapPfmFailureDetail } from "@/lib/oauth-pfm-return";
import { getPfmLinkedAccount } from "@/lib/oauth-pfm-pending-attach";
import { consumeConnectStart } from "@/lib/oauth-connect-start";
import { reconcilePfmAccounts } from "@/lib/providers/pfm-reconcile";
import type { Platform } from "@prisma/client";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

/** Bound how much of an axios error-response body we ever log — never the
 * whole thing (could be arbitrarily large / carry unrelated data), and never
 * secrets (PFM's error bodies are plain JSON error messages, not tokens). */
const MAX_LOGGED_BODY_LEN = 500;

/** Stringify + truncate an axios error-response body for a diagnostic log
 * line. Bounded so a large/unexpected upstream body can never bloat logs. */
function boundedResponseBody(data: unknown): string {
  let str: string;
  try {
    str = typeof data === "string" ? data : JSON.stringify(data);
  } catch {
    str = String(data);
  }
  return str.length > MAX_LOGGED_BODY_LEN
    ? `${str.slice(0, MAX_LOGGED_BODY_LEN)}…(truncated)`
    : str;
}

const VALID_PLATFORMS: Platform[] = [
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
  "FACEBOOK",
];

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) {
    // Session absent (in-app webview cookie jar, 24h expiry, private-mode
    // eviction). This is the path EVERY non-reviewer takes, so the old bare
    // JSON 401 here was the single largest "nothing happens" surface. Degrade
    // gracefully, transport-aware, resuming the connect after re-auth.
    const { platformParam: p, campaignIdRaw } = parsePfmCallbackParams(
      req,
      VALID_PLATFORMS,
    );
    const slug = p ? p.toLowerCase() : "post_for_me";
    // Resume the SAME connect after re-login: thread the campaign it carried
    // (from pfm_return) + the transport it ran under, not a bare restart.
    const startPath = p
      ? buildOAuthResumePath(slug, campaignIdRaw, readOAuthTransportCookie(req))
      : ACCOUNTS_SURFACE_PATH;
    return sessionExpiredResponse(req, slug, startPath);
  }

  const {
    platformParam,
    campaignIdRaw,
    returnUrlBase,
    providerAccountIds,
    isExplicitFailure,
    providerError,
  } = parsePfmCallbackParams(req, VALID_PLATFORMS);

  // A callback ARRIVED. That alone — regardless of success or failure — is
  // what clears the connect-start marker, which is why there is ONE call here
  // rather than one per terminal branch below. A marker left behind is read by
  // the user's NEXT start as `start_no_callback` (see lib/oauth-connect-start).
  if (platformParam) await consumeConnectStart(userId!, platformParam);

  const nextAuthUrl = process.env.NEXTAUTH_URL?.replace(/\/+$/, "") ?? "";

  const platformSlug =
    platformParam && VALID_PLATFORMS.includes(platformParam)
      ? platformParam.toLowerCase()
      : "post_for_me";

  // Re-parsed directly from the request URL (NOT parsePfmCallbackParams'
  // return shape, which several routes/tests depend on staying narrow) purely
  // for DIAGNOSTIC logging below — capturing whatever PFM's redirect actually
  // carried (provider/projectId/failedAccountIds) so a future failure is
  // diagnosable from Vercel logs alone, without guessing at PFM's payload.
  const rawParams = new URL(req.url).searchParams;

  // Route FAILURES back to the SAME destination a success would (the validated
  // returnUrlBase), preserving the error code — so a same-tab (mobile /
  // popup-blocked) join-wizard connect that fails lands back IN the wizard to
  // retry instead of being ejected to /accounts (P2-2). returnUrlBase is the
  // cookie's allow-listed wizard path when present, else the default /accounts,
  // so non-wizard connects are byte-identical to before. The error code and
  // detail slug are both fixed, allow-listed values (never raw upstream text),
  // so simple concatenation is safe.
  const failSep = returnUrlBase.includes("?") ? "&" : "?";
  const failUrl = (code: string, detail?: string): string => {
    const parts = [`error=${code}`];
    if (detail) parts.push(`detail=${detail}`);
    // Only the PFM failure code carries a platform hint today — wrong_platform
    // already conveys enough context via its own distinct code, and adding it
    // there is out of scope for this change.
    if (code === "post_for_me_failed") parts.push(`platform=${platformSlug}`);
    return `${nextAuthUrl}${returnUrlBase}${failSep}${parts.join("&")}`;
  };

  try {
    if (isExplicitFailure) {
      const detail = mapPfmFailureDetail(providerError);
      // Full PFM callback param set + our own context — the ONLY place this
      // failure surfaces server-side, so this is the log line that makes a
      // future "connection failed: post_for_me_failed" toast diagnosable
      // instead of an opaque slug (2026-07-20 investigation).
      console.warn("[post-for-me/callback] PFM reported OAuth failure", {
        provider: rawParams.get("provider"),
        projectId: rawParams.get("projectId"),
        accountIds: providerAccountIds,
        failedAccountIds:
          rawParams.get("failedAccountIds") ??
          rawParams.get("failed_account_ids") ??
          null,
        error: providerError,
        platform: platformParam ?? null,
        userId,
      });
      logOAuthFailure({
        branch: "provider_denied",
        platform: platformSlug,
        userId,
        detail,
      });
      const failRes = popupCloseOrRedirect(
        req,
        failUrl("post_for_me_failed", detail),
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
      logOAuthFailure({
        branch: "wrong_platform",
        platform: platformSlug,
        userId,
      });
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
    // When the failure came from an upstream HTTP call (e.g. reconcilePfmAccounts'
    // GET /v1/social-accounts 429/5xx-ing), `err.message` alone ("Request failed
    // with status code 429") discards the one thing that actually explains it —
    // the response status + body. Log both here (bounded, no secrets/tokens: PFM's
    // error bodies are plain JSON error text, never a credential).
    if (isAxiosError(err)) {
      console.error("[post-for-me/callback] error:", {
        status: err.response?.status ?? null,
        body: err.response?.data !== undefined
          ? boundedResponseBody(err.response.data)
          : null,
        message: err.message,
      });
    } else {
      console.error(
        "[post-for-me/callback] error:",
        err instanceof Error ? err.message : err,
      );
    }
    logOAuthFailure({
      branch: "token_exchange_failed",
      platform: platformSlug,
      userId,
      detail: "generic",
    });
    const errRes = popupCloseOrRedirect(
      req,
      failUrl("post_for_me_failed", "generic"),
      platformSlug,
      false,
    );
    errRes.cookies.delete("pfm_return");
    return errRes;
  }
}
