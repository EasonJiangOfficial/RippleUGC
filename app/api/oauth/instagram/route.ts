/**
 * GET /api/oauth/instagram?campaignId=xxx
 *
 * Provider-routed Instagram connect:
 *   - Admin / reviewer  → META_DIRECT (our own Meta app — Instagram API
 *     with Instagram Login). Same flow as before this route was
 *     refactored.
 *   - Everyone else     → POST_FOR_ME (postforme.dev) until our own Meta
 *     App Review approval lands.
 *
 * Required Meta App Dashboard config (META_DIRECT only):
 *   - OAuth redirect URI: <NEXTAUTH_URL>/api/oauth/instagram/callback
 *   - Permissions requested in App Review:
 *       instagram_business_basic
 *       instagram_business_content_publish
 *       instagram_business_manage_insights
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import {
  getProvider,
  resolveProviderForNewConnection,
} from "@/lib/providers/registry";
import {
  PFM_CONFIRM_PARAM,
  pfmAccountChoiceInterstitial,
  setPfmReturnCookie,
  setWizardReturnCookie,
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
  const { session, userId, error } = await requireSession();
  if (error) return error;

  const adminRole = (session?.user as { adminRole?: string } | undefined)
    ?.adminRole;
  const email = session?.user?.email ?? null;

  const { searchParams } = new URL(req.url);
  // Read from the QUERY, not readOAuthTransportCookie: the cookie is written
  // further down on the redirect response, so at interstitial time it does not
  // exist yet and the cookie reader would silently return the "popup" default
  // forever. The launcher stamps ?transport= on BOTH branches.
  const transport = normalizeTransport(
    searchParams.get(OAUTH_TRANSPORT_PARAM),
  );
  const rawCampaignId = searchParams.get("campaignId") || null;
  // IDOR defense-in-depth: never embed an unowned campaignId into the OAuth
  // state / return URL. The callback also re-validates ownership, but checking
  // here means a flow can't even be started pre-loaded with a victim's campaign.
  const campaignId =
    rawCampaignId &&
    (await prisma.campaign.findFirst({
      where: { id: rawCampaignId, userId: userId! },
      select: { id: true },
    }))
      ? rawCampaignId
      : null;

  // Account-level connect (no campaignId) may request an allow-listed return
  // destination — the join wizard's inline connect returns to
  // /campaigns/join?master=<id> after a same-tab OAuth round-trip. Off-list /
  // open-redirect values resolve to null → default /accounts return.
  const returnUrl = safeWizardReturnUrl(searchParams.get("returnUrl"));

  // In-app webviews (Instagram/TikTok/Facebook) break third-party OAuth — Meta's
  // in-app browser mishandles the cross-site cookie dance, so the connect would
  // dead-end. Intercept BEFORE any provider redirect with an actionable
  // open-in-your-browser page; `webview_ack=1` is the escape hatch so a
  // permitting webview is never hard-blocked.
  if (
    detectInAppWebview(req.headers.get("user-agent")) &&
    providerBlocksWebview("instagram") &&
    searchParams.get(WEBVIEW_ACK_PARAM) !== "1"
  ) {
    logOAuthFailure({ branch: "webview_blocked", platform: "instagram", userId });
    return webviewOpenInBrowserInterstitial(req, "instagram");
  }

  const providerName = resolveProviderForNewConnection({
    adminRole,
    email,
    platform: "INSTAGRAM",
  });

  // OUTSTAND owns its own hosted connect page, so it deliberately does NOT
  // implement `buildAuthRedirectUrl` — calling it throws. Hand the creator to
  // the Outstand start route instead, which mints the signed state cookie and
  // redirects. Doing the swap HERE rather than in the UI means every existing
  // "Connect" button keeps working unchanged, on every surface.
  if (providerName === "OUTSTAND") {
    const outstandStart = new URL("/api/oauth/outstand/start", req.url);
    outstandStart.searchParams.set("network", "instagram");
    // `campaignId` is the OWNERSHIP-VALIDATED value, never the raw param.
    if (campaignId) outstandStart.searchParams.set("campaignId", campaignId);
    const rawTransport = searchParams.get(OAUTH_TRANSPORT_PARAM);
    if (rawTransport) {
      outstandStart.searchParams.set(OAUTH_TRANSPORT_PARAM, rawTransport);
    }
    return NextResponse.redirect(outstandStart);
  }

  if (
    providerName === "POST_FOR_ME" &&
    searchParams.get(PFM_CONFIRM_PARAM) !== "1"
  ) {
    // `campaignId` here is the OWNERSHIP-VALIDATED value, never the raw param.
    return pfmAccountChoiceInterstitial(req, "INSTAGRAM", {
      transport,
      campaignId,
    });
  }

  // Past the interstitial gate ⇒ this is a REAL connect start (merely VIEWING
  // the interstitial is not). `logOAuthStart` is the denominator every failure
  // branch is measured against; `recordConnectStart` arms the marker a later
  // start consumes to prove this one's callback never arrived. Both fail open.
  logOAuthStart({
    platform: "instagram",
    transport,
    provider: providerName,
    campaignScoped: campaignId !== null,
    userId,
  });
  await recordConnectStart(userId!, "INSTAGRAM", { transport, campaignId });

  try {
    const provider = await getProvider(providerName);
    const url = await provider.buildAuthRedirectUrl({
      userId: userId!,
      platform: "INSTAGRAM",
      campaignId,
      returnUrl: campaignId ? `/campaigns/${campaignId}` : ACCOUNTS_SURFACE_PATH,
    });
    console.log(
      `[oauth/instagram] routing to provider=${providerName} user=${userId}`,
    );
    const res = NextResponse.redirect(url);
    // Persist the launcher's transport choice so the callback picks a real 302
    // (redirect) vs the HTML+postMessage bridge (popup). Absent ⇒ popup.
    setOAuthTransportCookie(res, transport);
    // PFM Quickstart ignores per-request redirect overrides, so the
    // callback gets no query params — stash the return destination in a
    // cookie it can read instead.
    if (providerName === "POST_FOR_ME") {
      setPfmReturnCookie(res, { platform: "INSTAGRAM", campaignId, returnUrl });
      // Reliable campaign bind: the PFM webhook (which knows the exact account)
      // consumes this to attach the just-connected account to the campaign,
      // instead of racing the client poll. No-op when there's no campaign.
      await setPfmPendingAttach(userId!, "INSTAGRAM", campaignId);
      // PFM connects use pfm_return, never wizard_return. Clear any stale
      // wizard_return so it can't later hijack a DIRECT connect (P2-4).
      res.cookies.delete("wizard_return");
    } else if (!campaignId && returnUrl) {
      // Reviewer META_DIRECT account-level connect: carry the validated wizard
      // return so a same-tab round-trip lands back in the join wizard (P2-1).
      setWizardReturnCookie(res, returnUrl);
    } else {
      // Ordinary direct start (campaign connect, or account-level WITHOUT a
      // wizard return): expire any stale wizard_return cookie so a prior 15-min
      // TTL cookie can't redirect this normal connect into an old join wizard
      // (P2-4).
      res.cookies.delete("wizard_return");
    }
    return res;
  } catch (err: unknown) {
    console.error(
      `[oauth/instagram] provider=${providerName} init failed:`,
      err instanceof Error ? err.message : err,
    );
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to initiate Instagram OAuth",
      },
      { status: 500 },
    );
  }
}
