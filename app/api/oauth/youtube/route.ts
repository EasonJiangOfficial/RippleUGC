/**
 * GET /api/oauth/youtube?campaignId=xxx
 * campaignId is optional — if provided the new account is assigned to that
 * campaign.
 *
 * Provider-routed YouTube connect (mirrors the Instagram/TikTok start routes):
 *   - Reviewer (adminRole === "REVIEWER") → YOUTUBE_DIRECT. Keeps the direct
 *     Google OAuth flow (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET) — the same
 *     client already configured for NextAuth + Google Drive.
 *   - Everyone else (USER + ADMIN) → POST_FOR_ME. We hand off to PFM's hosted
 *     OAuth so the project's 10k-units/day YouTube Data API quota isn't burned
 *     by the whole user base.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { storeOAuthNonce } from "@/lib/oauth-state";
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
import crypto from "crypto";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";

export async function GET(req: NextRequest): Promise<NextResponse> {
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
  // /campaigns/join?master=<id>. Only consumed on the PFM branch below (the
  // reviewer YOUTUBE_DIRECT branch has no PFM return cookie).
  const returnUrl = safeWizardReturnUrl(searchParams.get("returnUrl"));

  // In-app webview guard (see instagram/route.ts) — Google returns
  // 403 disallowed_useragent in embedded webviews, so intercept before the
  // redirect; webview_ack=1 is the escape hatch.
  if (
    detectInAppWebview(req.headers.get("user-agent")) &&
    providerBlocksWebview("youtube") &&
    searchParams.get(WEBVIEW_ACK_PARAM) !== "1"
  ) {
    logOAuthFailure({ branch: "webview_blocked", platform: "youtube", userId });
    return webviewOpenInBrowserInterstitial(req, "youtube");
  }

  const providerName = resolveProviderForNewConnection({
    adminRole,
    email,
    platform: "YOUTUBE",
  });

  // OUTSTAND owns its own hosted connect page, so it deliberately does NOT
  // implement `buildAuthRedirectUrl` — calling it throws. Hand the creator to
  // the Outstand start route instead, which mints the signed state cookie and
  // redirects. Doing the swap HERE rather than in the UI means every existing
  // "Connect" button keeps working unchanged, on every surface.
  if (providerName === "OUTSTAND") {
    const outstandStart = new URL("/api/oauth/outstand/start", req.url);
    outstandStart.searchParams.set("network", "youtube");
    // `campaignId` is the OWNERSHIP-VALIDATED value, never the raw param.
    if (campaignId) outstandStart.searchParams.set("campaignId", campaignId);
    const rawTransport = searchParams.get(OAUTH_TRANSPORT_PARAM);
    if (rawTransport) {
      outstandStart.searchParams.set(OAUTH_TRANSPORT_PARAM, rawTransport);
    }
    return NextResponse.redirect(outstandStart);
  }

  // Non-reviewers route through Post for Me's hosted OAuth. The interstitial
  // gate is hoisted out of the provider branch so the connect-start telemetry
  // below covers the DIRECT branch too (a reviewer connect is a start as much
  // as a PFM one) without being duplicated into both.
  if (
    providerName === "POST_FOR_ME" &&
    searchParams.get(PFM_CONFIRM_PARAM) !== "1"
  ) {
    // `campaignId` here is the OWNERSHIP-VALIDATED value, never the raw param.
    return pfmAccountChoiceInterstitial(req, "YOUTUBE", {
      transport,
      campaignId,
    });
  }

  // Past the interstitial gate ⇒ a REAL connect start (see instagram/route.ts).
  logOAuthStart({
    platform: "youtube",
    transport,
    provider: providerName,
    campaignScoped: campaignId !== null,
    userId,
  });
  await recordConnectStart(userId!, "YOUTUBE", { transport, campaignId });

  if (providerName === "POST_FOR_ME") {
    try {
      const provider = await getProvider(providerName);
      const url = await provider.buildAuthRedirectUrl({
        userId: userId!,
        platform: "YOUTUBE",
        campaignId,
        returnUrl: campaignId ? `/campaigns/${campaignId}` : ACCOUNTS_SURFACE_PATH,
      });
      console.log(
        `[oauth/youtube] routing to provider=${providerName} user=${userId}`,
      );
      const res = NextResponse.redirect(url);
      // Persist the launcher's transport choice (see instagram/route.ts).
      setOAuthTransportCookie(res, transport);
      // PFM Quickstart ignores per-request redirect overrides, so the
      // callback gets no query params — stash the return destination in a
      // cookie it can read instead.
      setPfmReturnCookie(res, { platform: "YOUTUBE", campaignId, returnUrl });
      // Reliable campaign bind via the PFM webhook (see oauth-pfm-pending-attach).
      await setPfmPendingAttach(userId!, "YOUTUBE", campaignId);
      // PFM connects use pfm_return, never wizard_return. Clear any stale
      // wizard_return so it can't later hijack a DIRECT connect (P2-4).
      res.cookies.delete("wizard_return");
      return res;
    } catch (err: unknown) {
      console.error(
        `[oauth/youtube] provider=${providerName} init failed:`,
        err instanceof Error ? err.message : err,
      );
      return NextResponse.json(
        {
          error:
            err instanceof Error
              ? err.message
              : "Failed to initiate YouTube OAuth",
        },
        { status: 500 },
      );
    }
  }

  // Reviewer → direct Google OAuth for the YouTube Data API.
  // Generate nonce and store in Redis for CSRF verification on callback.
  const nonce = crypto.randomUUID();
  await storeOAuthNonce(userId!, nonce);
  const state = campaignId ? `${nonce}:${campaignId}` : nonce;

  const redirectUri = `${process.env.NEXTAUTH_URL}/api/oauth/youtube/callback`;
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID!,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: [
      "https://www.googleapis.com/auth/youtube.upload",
      "https://www.googleapis.com/auth/youtube.readonly",
    ].join(" "),
    // access_type=offline + prompt=consent guarantees a refresh_token on every connect
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });

  console.log(`[oauth/youtube] routing to provider=YOUTUBE_DIRECT user=${userId}`);
  const res = NextResponse.redirect(`${GOOGLE_AUTH_URL}?${params.toString()}`);
  // Persist the launcher's transport choice (see instagram/route.ts).
  setOAuthTransportCookie(res, transport);
  if (!campaignId && returnUrl) {
    // Reviewer YOUTUBE_DIRECT account-level connect: carry the validated wizard
    // return so a same-tab round-trip lands back in the join wizard (P2-1).
    setWizardReturnCookie(res, returnUrl);
  } else {
    // Ordinary direct start (campaign connect, or account-level WITHOUT a wizard
    // return): expire any stale wizard_return cookie so a prior 15-min TTL cookie
    // can't redirect this normal connect into an old join wizard (P2-4).
    res.cookies.delete("wizard_return");
  }
  return res;
}
