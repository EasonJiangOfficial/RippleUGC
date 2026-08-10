/**
 * GET /api/oauth/youtube/callback
 * Google OAuth callback for YouTube Data API.
 * Exchanges code for access + refresh tokens, fetches the channel,
 * and saves a ConnectedAccount with platform=YOUTUBE.
 */
import { NextRequest, after } from "next/server";
import axios, { isAxiosError } from "axios";
import { requireSession } from "@/lib/session";
import { consumeConnectStart } from "@/lib/oauth-connect-start";
import { prisma } from "@/lib/prisma";
import { addSeconds } from "date-fns";
import { encrypt } from "@/lib/encrypt";
import { syncYouTubePosts } from "@/lib/sync/youtube-sync";
import { matchQueue } from "@/lib/queue";
import { migrateLinksAfterReconnect } from "@/lib/matching/migrate-links";
import { requireDefined } from "@/lib/guards";
import { verifyOAuthNonce } from "@/lib/oauth-state";
import { resolveCreatorCampaignBinding } from "@/lib/connected-account/admin-connect";
import { popupCloseOrRedirect, sessionExpiredResponse } from "@/lib/oauth-callback";
import { logOAuthFailure, branchForReason } from "@/lib/oauth-telemetry";
import {
  buildOAuthResumePath,
  readOAuthTransportCookie,
} from "@/lib/oauth-transport";
import { readWizardReturnCookie } from "@/lib/oauth-pfm-return";
import { findConflictingClaim } from "@/lib/connected-account/claim-guard";
import { recordFingerprintAndEnforce } from "@/lib/connected-account/trial-fingerprint";
import { isReviewer } from "@/lib/feature-flags";
import {
  syncAllGroupInspirationsForCreator,
  syncBrandInspirationForCreator,
} from "@/lib/brand-inspiration";
import { withRouteAlerts } from "@/lib/alerts/wrappers";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { reconcileConnectedAccountsIntoPopularCreators } from "@/lib/inspiration/connected-account-popular-sync";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const YOUTUBE_CHANNELS_URL = "https://www.googleapis.com/youtube/v3/channels";

interface YouTubeChannel {
  id: string;
  snippet?: {
    title?: string;
    customUrl?: string;
  };
}

/**
 * Wizard-aware failure redirect. Account-level wizard connects carry a validated
 * wizard_return cookie — route FAILURES back to the wizard WITH the error code
 * (matching the post-for-me failUrl pattern) so a mobile / popup-blocked creator
 * sees why and can retry inline, instead of being ejected to /accounts (P2-2).
 * Campaign / non-wizard connects have no cookie → default /accounts, unchanged.
 * The cookie is re-validated against the strict allow-list at read time (no open
 * redirect). Clears the one-shot cookie either way.
 */
function youtubeFail(req: NextRequest, reason: string): import("next/server").NextResponse {
  logOAuthFailure({ branch: branchForReason(reason), platform: "youtube", reason });
  const base = readWizardReturnCookie(req) ?? ACCOUNTS_SURFACE_PATH;
  const sep = base.includes("?") ? "&" : "?";
  const res = popupCloseOrRedirect(
    req,
    `${process.env.NEXTAUTH_URL}${base}${sep}error=${encodeURIComponent(reason)}`,
    "youtube",
    false,
  );
  res.cookies.delete("wizard_return");
  return res;
}

export const GET = withRouteAlerts(
  {
    source: ALERT_SOURCES.API_OAUTH_YOUTUBE,
    code: ALERT_CODES.OAUTH_TOKEN_EXCHANGE_FAILED,
  },
  youtubeCallbackHandler,
);

async function youtubeCallbackHandler(req: NextRequest) {
  const { session, userId, error } = await requireSession();
  if (error) {
    // Session absent → degrade gracefully (transport-aware) instead of a bare
    // 401. Resume the SAME connect: campaignId rides in the OAuth state.
    const stateForResume = new URL(req.url).searchParams.get("state");
    const resumeCampaignId = stateForResume?.includes(":")
      ? stateForResume.split(":").slice(1).join(":")
      : null;
    return sessionExpiredResponse(
      req,
      "youtube",
      buildOAuthResumePath("youtube", resumeCampaignId, readOAuthTransportCookie(req)),
    );
  }

  // A callback ARRIVED — clears the connect-start marker regardless of outcome
  // (see lib/oauth-connect-start).
  await consumeConnectStart(userId!, "YOUTUBE");

  // Defense in depth: only reviewers reach this direct callback. USER and
  // ADMIN are routed to Post for Me's hosted OAuth (see /api/oauth/youtube),
  // so a non-reviewer here means a tampered or stale redirect — reject it
  // before the token exchange so it can't bind a YOUTUBE_DIRECT account and
  // burn the project's shared YouTube Data API quota.
  const adminRole = (session?.user as { adminRole?: string } | undefined)
    ?.adminRole;
  const email = session?.user?.email ?? null;
  if (!isReviewer(adminRole)) {
    console.warn(
      "[youtube/callback] non-reviewer landed on direct callback; redirecting",
      { userId, email },
    );
    return youtubeFail(req, "provider_mismatch");
  }

  const { searchParams } = new URL(req.url);
  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const errorParam = searchParams.get("error");

  // Verify OAuth state nonce to prevent CSRF
  const nonceValid = await verifyOAuthNonce(userId!, state);
  if (!nonceValid) {
    return youtubeFail(req, "invalid_state");
  }

  // Extract campaignId from the state param (format: "nonce:campaignId" or just "nonce")
  const rawCampaignId = state?.includes(":") ? state!.split(":").slice(1).join(":") : null;

  // Verify the authenticated user actually owns the requested campaign — prevents
  // an attacker from binding their freshly-connected YT channel to a victim's campaign.
  //
  // Unlike the IG/TikTok callbacks (which silently drop an unowned campaign),
  // this one HARD-FAILS on NOT_OWNED, and that stays exactly as it was.
  // ADMIN_CONTROLLED is deliberately NOT routed into that failure: a boosted
  // campaign IS the creator's, they simply do not choose its posting account
  // (lib/connected-account/admin-connect-policy.ts). So the channel connects
  // ACCOUNT-LEVEL — the same outcome as a no-campaign connect, and the same
  // outcome the other two callbacks produce — instead of dead-ending the user
  // on an `invalid_campaign` screen that would send them to support with the
  // wrong question.
  let campaignId: string | null = null;
  if (rawCampaignId) {
    const binding = await resolveCreatorCampaignBinding(rawCampaignId, userId!);
    if (binding.reason === "NOT_OWNED") {
      console.warn("[youtube/callback] Rejected campaignId not owned by user:", { userId, rawCampaignId });
      return youtubeFail(req, "invalid_campaign");
    }
    if (binding.reason === "ADMIN_CONTROLLED") {
      console.warn(
        "[youtube/callback] campaign is BOOSTED — its posting account is admin-bound; " +
          "connecting account-level instead:",
        { userId, rawCampaignId },
      );
    }
    campaignId = binding.bind;
  }

  if (errorParam || !code) {
    console.error("[youtube/callback] Denied or no code. errorParam:", errorParam);
    return youtubeFail(req, "youtube_denied");
  }

  requireDefined(code, "OAuth authorization code");
  requireDefined(userId, "authenticated session");

  try {
    // Step 1: Exchange code for access + refresh tokens
    const tokenForm = new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID!,
      client_secret: process.env.GOOGLE_CLIENT_SECRET!,
      code,
      grant_type: "authorization_code",
      redirect_uri: `${process.env.NEXTAUTH_URL}/api/oauth/youtube/callback`,
    });

    const tokenRes = await axios.post(GOOGLE_TOKEN_URL, tokenForm.toString(), {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });

    const accessToken: string = tokenRes.data.access_token;
    const refreshToken: string | undefined = tokenRes.data.refresh_token;
    const expiresIn: number = tokenRes.data.expires_in;

    if (!refreshToken) {
      // We always pass prompt=consent so this should be impossible — log loudly.
      console.warn("[youtube/callback] No refresh_token returned — token cannot be auto-refreshed");
    }

    // Step 2: Fetch the user's YouTube channels
    const channelsRes = await axios.get(YOUTUBE_CHANNELS_URL, {
      params: { part: "id,snippet", mine: "true" },
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    const channels: YouTubeChannel[] = channelsRes.data?.items ?? [];
    if (channels.length === 0) {
      console.error("[youtube/callback] No YouTube channels found for this Google account");
      return youtubeFail(req, "youtube_no_channel");
    }

    if (channels.length > 1) {
      console.warn(
        `[youtube/callback] Multiple channels found (${channels.length}) — auto-picking first: ${channels[0].id}`,
      );
    }

    const channel = channels[0];
    const channelId = channel.id;
    const username = channel.snippet?.title ?? "YouTube Channel";

    const encryptedAccessToken = encrypt(accessToken);
    const encryptedRefreshToken = refreshToken ? encrypt(refreshToken) : null;

    // One-account-per-user: block if this YouTube channel is already connected
    // (live) to a DIFFERENT RippleUGC user — they must disconnect it there
    // first. Reconnects by the same user pass (check excludes userId).
    const claimConflict = await findConflictingClaim({
      platform: "YOUTUBE",
      platformUserId: channelId,
      userId: userId!,
    });
    if (claimConflict) {
      return youtubeFail(req, "account_in_use");
    }

    await prisma.connectedAccount.upsert({
      where: {
        userId_platform_platformUserId: {
          userId: userId!,
          platform: "YOUTUBE",
          platformUserId: channelId,
        },
      },
      create: {
        userId: userId!,
        platform: "YOUTUBE",
        platformUserId: channelId,
        username,
        // This direct callback only fires for reviewers (USER/ADMIN route
        // through PFM). Lock the row to YOUTUBE_DIRECT so the provider
        // abstraction routes publish + sync to the YouTube Data API.
        provider: "YOUTUBE_DIRECT",
        accessToken: encryptedAccessToken,
        refreshToken: encryptedRefreshToken,
        tokenExpiresAt: addSeconds(new Date(), expiresIn),
        ...(campaignId ? { campaignId } : {}),
      },
      update: {
        username,
        provider: "YOUTUBE_DIRECT",
        accessToken: encryptedAccessToken,
        // Only overwrite refresh token if we got a new one (Google may omit on subsequent connects)
        ...(encryptedRefreshToken ? { refreshToken: encryptedRefreshToken } : {}),
        tokenExpiresAt: addSeconds(new Date(), expiresIn),
        disconnectedAt: null,
        campaignId: campaignId ?? undefined,
      },
    });

    // Initial sync of ALL YouTube videos. Runs in `after()` so the
    // serverless function stays alive until the full-history sync
    // finishes — a bare fire-and-forget promise gets killed by Vercel
    // the moment the OAuth redirect response is returned, truncating
    // the sync mid-loop (the same failure mode the IG + TikTok
    // callbacks were already fixed for). That kill left freshly
    // connected channels with zero/partial PlatformPost rows and an
    // accounts page reading "0 posts".
    const savedAccount = await prisma.connectedAccount.findFirst({
      where: { userId: userId!, platform: "YOUTUBE", platformUserId: channelId },
    });
    if (savedAccount) {
      // Fire-and-forget: popular-creators corpus reconciliation (owner
      // ruling 2026-07-23) — the "immediate hook" so this channel joins the
      // corpus right away instead of waiting for the next daily-sync tick.
      // See lib/inspiration/connected-account-popular-sync.ts.
      reconcileConnectedAccountsIntoPopularCreators({
        connectedAccountId: savedAccount.id,
      }).catch((err) =>
        console.error(
          "[youtube/callback] reconcileConnectedAccountsIntoPopularCreators failed:",
          err instanceof Error ? err.message : String(err),
        ),
      );

      after(async () => {
        try {
          await syncYouTubePosts(savedAccount.id, channelId, accessToken);
          await migrateLinksAfterReconnect(userId!, savedAccount.id);
          await matchQueue.add(
            "match-after-oauth",
            { userId: userId! },
            { jobId: `match-user-${userId}` },
          );
        } catch (err: unknown) {
          console.error(
            "[youtube/callback] Initial sync or match trigger failed:",
            err instanceof Error ? err.message : String(err),
          );
        }

        // Propagate the newly-connected account to every brand this creator
        // belongs to (still post-response; never blocks OAuth success).
        try {
          const memberships = await prisma.brandMembership.findMany({
            where: { creatorId: userId! },
            select: { brandId: true },
          });
          await Promise.all(
            memberships.map((m) =>
              syncBrandInspirationForCreator(m.brandId, userId!),
            ),
          );
          await syncAllGroupInspirationsForCreator(userId!);
        } catch (err: unknown) {
          console.error(
            "[youtube/callback] Brand inspiration sync failed:",
            err instanceof Error ? err.message : String(err),
          );
        }
      });
    }

    // Anti-trial-recycle: record the fingerprint; if recycled from a non-paying
    // account, the connecting account is dropped to FREE (connect still succeeds).
    const { recycled } = await recordFingerprintAndEnforce({
      platform: "YOUTUBE",
      platformUserId: channelId,
      userId: userId!,
    });

    // Account-level connect may carry a validated wizard return (join wizard's
    // inline connect); campaign connects always return to the campaign (P2-1).
    const wizardReturn = readWizardReturnCookie(req);
    // Success (incl. recycled) honors the validated wizard return so an
    // account-level wizard connect lands back in the wizard, not /accounts
    // (P2-1). Recycled stays OFF the campaign page (its trial notice belongs on
    // the wizard/accounts) — so it uses wizardReturn ?? /accounts, matching the
    // prior always-/accounts behaviour for non-wizard recycled connects.
    const successBase = recycled
      ? wizardReturn ?? ACCOUNTS_SURFACE_PATH
      : campaignId
        ? `/campaigns/${campaignId}`
        : wizardReturn ?? ACCOUNTS_SURFACE_PATH;
    const successSep = successBase.includes("?") ? "&" : "?";
    const redirect = recycled
      ? `${successBase}${successSep}success=youtube&notice=trial_recycled`
      : `${successBase}${successSep}success=youtube`;
    const res = popupCloseOrRedirect(
      req,
      `${process.env.NEXTAUTH_URL}${redirect}`,
      "youtube",
      true,
    );
    res.cookies.delete("wizard_return");
    return res;
  } catch (err: unknown) {
    const axErr = isAxiosError(err) ? err : null;
    const detail =
      axErr?.response?.data?.error_description ??
      axErr?.response?.data?.error?.message ??
      axErr?.response?.data?.error ??
      (err instanceof Error ? err.message : "Unknown error");
    const status = axErr?.response?.status ?? "unknown";
    const step = axErr?.config?.url?.includes("oauth2.googleapis.com/token")
      ? "token_exchange"
      : axErr?.config?.url?.includes("youtube/v3/channels")
        ? "fetch_channel"
        : "unknown_step";
    const safeParams = { ...axErr?.config?.params };
    delete safeParams.client_secret;
    delete safeParams.access_token;
    console.error(
      `[youtube/callback] OAuth error — step: ${step}, HTTP ${status}, detail: ${detail}`,
    );
    console.error(`[youtube/callback] Request URL:`, axErr?.config?.url);
    console.error(
      `[youtube/callback] Request params (sanitized):`,
      JSON.stringify(safeParams),
    );
    return youtubeFail(req, "youtube_failed");
  }
}
