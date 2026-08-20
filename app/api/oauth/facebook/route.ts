/**
 * GET /api/oauth/facebook?campaignId=xxx
 * campaignId is optional — if provided the new account is assigned to that
 * campaign.
 *
 * Facebook connect — Phase 1 is Post-for-Me ONLY (no direct provider):
 *   - EVERYONE (USER / ADMIN / REVIEWER) → POST_FOR_ME. PFM holds its own
 *     approved Meta credentials, so Facebook Pages connect through PFM's
 *     hosted OAuth with zero Meta App Review on our side.
 *   - FACEBOOK_DIRECT (our own Meta app, reviewer-only — mirroring the
 *     META_DIRECT/TIKTOK_DIRECT/YOUTUBE_DIRECT pattern) is explicitly
 *     Phase 2: see docs/plans/facebook-integration.md §3.4. Until it ships,
 *     this route does NOT consult resolveProviderForNewConnection — there
 *     is no direct provider for FACEBOOK to route a reviewer to
 *     (resolveDirectProviderFor would throw).
 *
 * Mirrors the PFM branch of the Instagram/TikTok/YouTube start routes:
 * build PFM's hosted auth URL, then stash platform + campaign in the
 * `pfm_return` cookie (PFM Quickstart ignores per-request redirect
 * overrides, so the callback gets no query params).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import {
  getProvider,
  resolveNonAdminProvider,
} from "@/lib/providers/registry";
import {
  setPfmReturnCookie,
  safeWizardReturnUrl,
} from "@/lib/oauth-pfm-return";
import { setPfmPendingAttach } from "@/lib/oauth-pfm-pending-attach";
import {
  OAUTH_TRANSPORT_PARAM,
  normalizeTransport,
  setOAuthTransportCookie,
} from "@/lib/oauth-transport";
import {
  detectInAppWebview,
  providerBlocksWebview,
  webviewOpenInBrowserInterstitial,
  WEBVIEW_ACK_PARAM,
} from "@/lib/oauth-webview";
import { logOAuthFailure, logOAuthStart } from "@/lib/oauth-telemetry";
import { recordConnectStart } from "@/lib/oauth-connect-start";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

export async function GET(req: NextRequest): Promise<NextResponse> {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const transport = normalizeTransport(
    searchParams.get(OAUTH_TRANSPORT_PARAM),
  );
  const campaignId = searchParams.get("campaignId") || null;
  // Account-level connect (no campaignId) may request an allow-listed return
  // destination — the join wizard's inline connect returns to
  // /campaigns/join?master=<id> after a same-tab OAuth round-trip.
  const returnUrl = safeWizardReturnUrl(searchParams.get("returnUrl"));

  // In-app webview guard (see instagram/route.ts) — intercept before the PFM
  // redirect; webview_ack=1 is the escape hatch.
  if (
    detectInAppWebview(req.headers.get("user-agent")) &&
    providerBlocksWebview("facebook") &&
    searchParams.get(WEBVIEW_ACK_PARAM) !== "1"
  ) {
    logOAuthFailure({ branch: "webview_blocked", platform: "facebook", userId });
    return webviewOpenInBrowserInterstitial(req, "facebook");
  }

  // A REAL connect start (see instagram/route.ts). Facebook has no PFM
  // interstitial gate, so this is simply the first point past the webview guard.
  logOAuthStart({
    platform: "facebook",
    transport,
    provider: "POST_FOR_ME",
    campaignScoped: campaignId !== null,
    userId,
  });
  await recordConnectStart(userId!, "FACEBOOK", { transport, campaignId });

  // OUTSTAND owns its own hosted connect page and deliberately does not
  // implement `buildAuthRedirectUrl`. This route hardcodes POST_FOR_ME because
  // FACEBOOK_DIRECT is Phase 2 (see the docblock) — but with the non-admin
  // provider switched to OUTSTAND, PFM is not the right destination either, so
  // hand off to the Outstand start route the same way the other three do.
  if (resolveNonAdminProvider() === "OUTSTAND") {
    const outstandStart = new URL("/api/oauth/outstand/start", req.url);
    outstandStart.searchParams.set("network", "facebook");
    if (campaignId) outstandStart.searchParams.set("campaignId", campaignId);
    const rawTransport = searchParams.get(OAUTH_TRANSPORT_PARAM);
    if (rawTransport) {
      outstandStart.searchParams.set(OAUTH_TRANSPORT_PARAM, rawTransport);
    }
    return NextResponse.redirect(outstandStart);
  }

  try {
    const provider = await getProvider("POST_FOR_ME");
    const url = await provider.buildAuthRedirectUrl({
      userId: userId!,
      platform: "FACEBOOK",
      campaignId,
      returnUrl: campaignId ? `/campaigns/${campaignId}` : ACCOUNTS_SURFACE_PATH,
    });
    console.log(
      `[oauth/facebook] routing to provider=POST_FOR_ME user=${userId}`,
    );
    const res = NextResponse.redirect(url);
    // Persist the launcher's transport choice (see instagram/route.ts).
    setOAuthTransportCookie(res, transport);
    // PFM Quickstart ignores per-request redirect overrides, so the
    // callback gets no query params — stash the return destination in a
    // cookie it can read instead.
    setPfmReturnCookie(res, { platform: "FACEBOOK", campaignId, returnUrl });
    // Reliable campaign bind via the PFM webhook (see oauth-pfm-pending-attach).
    await setPfmPendingAttach(userId!, "FACEBOOK", campaignId);
    return res;
  } catch (err: unknown) {
    console.error(
      "[oauth/facebook] provider=POST_FOR_ME init failed:",
      err instanceof Error ? err.message : err,
    );
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to initiate Facebook OAuth",
      },
      { status: 500 },
    );
  }
}
