/**
 * GET /api/oauth/tiktok?campaignId=xxx
 *
 * Provider-routed TikTok connect:
 *   - Admin / reviewer  → TIKTOK_DIRECT (our own TikTok app)
 *   - Everyone else     → POST_FOR_ME (postforme.dev) until our own TikTok
 *     `video.publish` approval lands.
 *
 * campaignId is optional — if provided, the new account will be assigned
 * to that campaign on completion.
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

export async function GET(req: NextRequest) {
  const { session, userId, error } = await requireSession();
  if (error) return error;

  const adminRole = (session?.user as { adminRole?: string } | undefined)
    ?.adminRole;
  const email = session?.user?.email ?? null;

  const { searchParams } = new URL(req.url);
  // From the QUERY, not the cookie — the cookie is written on the redirect
  // response below, so it does not exist yet at interstitial time (see
  // instagram/route.ts).
  const transport = normalizeTransport(
    searchParams.get(OAUTH_TRANSPORT_PARAM),
  );
  const rawCampaignId = searchParams.get("campaignId") || null;
  // IDOR defense-in-depth: never embed an unowned campaignId into OAuth state /
  // the return URL (the callback also re-validates ownership).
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
  // /campaigns/join?master=<id> after a same-tab OAuth round-trip.
  const returnUrl = safeWizardReturnUrl(searchParams.get("returnUrl"));

  // In-app webview guard (see instagram/route.ts) — intercept before any
  // provider redirect; webview_ack=1 is the escape hatch.
  if (
    detectInAppWebview(req.headers.get("user-agent")) &&
    providerBlocksWebview("tiktok") &&
    searchParams.get(WEBVIEW_ACK_PARAM) !== "1"
  ) {
    logOAuthFailure({ branch: "webview_blocked", platform: "tiktok", userId });
    return webviewOpenInBrowserInterstitial(req, "tiktok");
  }

  const providerName = resolveProviderForNewConnection({
    adminRole,
    email,
    platform: "TIKTOK",
  });

  // OUTSTAND owns its own hosted connect page, so it deliberately does NOT
  // implement `buildAuthRedirectUrl` — calling it throws. Hand the creator to
  // the Outstand start route instead, which mints the signed state cookie and
  // redirects. Doing the swap HERE rather than in the UI means every existing
  // "Connect" button keeps working unchanged, on every surface.
  if (providerName === "OUTSTAND") {
    const outstandStart = new URL("/api/oauth/outstand/start", req.url);
    outstandStart.searchParams.set("network", "tiktok");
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
    return pfmAccountChoiceInterstitial(req, "TIKTOK", {
      transport,
      campaignId,
    });
  }

  // Past the interstitial gate ⇒ a REAL connect start (see instagram/route.ts).
  logOAuthStart({
    platform: "tiktok",
    transport,
    provider: providerName,
    campaignScoped: campaignId !== null,
    userId,
  });
  await recordConnectStart(userId!, "TIKTOK", { transport, campaignId });

  try {
    const provider = await getProvider(providerName);
    const url = await provider.buildAuthRedirectUrl({
      userId: userId!,
      platform: "TIKTOK",
      campaignId,
      returnUrl: campaignId ? `/campaigns/${campaignId}` : ACCOUNTS_SURFACE_PATH,
    });
    console.log(
      `[oauth/tiktok] routing to provider=${providerName} user=${userId}`,
    );
    const res = NextResponse.redirect(url);
    // Persist the launcher's transport choice (see instagram/route.ts).
    setOAuthTransportCookie(res, transport);
    // PFM Quickstart ignores per-request redirect overrides, so the
    // callback gets no query params — stash the return destination in a
    // cookie it can read instead.
    if (providerName === "POST_FOR_ME") {
      setPfmReturnCookie(res, { platform: "TIKTOK", campaignId, returnUrl });
      // Reliable campaign bind: the PFM webhook (which knows the exact account)
      // consumes this to attach the just-connected account to the campaign,
      // instead of racing the client poll. No-op when there's no campaign.
      await setPfmPendingAttach(userId!, "TIKTOK", campaignId);
      // PFM connects use pfm_return, never wizard_return. Clear any stale
      // wizard_return so it can't later hijack a DIRECT connect (P2-4).
      res.cookies.delete("wizard_return");
    } else if (!campaignId && returnUrl) {
      // Reviewer TIKTOK_DIRECT account-level connect: carry the validated
      // wizard return so a same-tab round-trip lands back in the wizard (P2-1).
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
      `[oauth/tiktok] provider=${providerName} init failed:`,
      err instanceof Error ? err.message : err,
    );
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to initiate TikTok OAuth",
      },
      { status: 500 },
    );
  }
}
