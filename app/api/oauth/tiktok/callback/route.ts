/**
 * GET /api/oauth/tiktok/callback
 * Exchanges auth code for tokens, saves ConnectedAccount with optional campaignId.
 */
import { NextRequest, after } from "next/server";
import axios, { isAxiosError } from "axios";
import { requireSession } from "@/lib/session";
import { consumeConnectStart } from "@/lib/oauth-connect-start";
import { prisma } from "@/lib/prisma";
import { addSeconds } from "date-fns";
import { encrypt } from "@/lib/encrypt";
import { syncTikTokPosts } from "@/lib/sync/tiktok-sync";
import { matchQueue, matchJobId } from "@/lib/queue";
import { migrateLinksAfterReconnect } from "@/lib/matching/migrate-links";
import { requireDefined } from "@/lib/guards";
import { verifyOAuthNonce, consumePkceVerifier } from "@/lib/oauth-state";
import { creatorBindableCampaignId } from "@/lib/connected-account/admin-connect";
import { popupCloseOrRedirect, sessionExpiredResponse } from "@/lib/oauth-callback";
import { logOAuthFailure, branchForReason } from "@/lib/oauth-telemetry";
import {
  buildOAuthResumePath,
  readOAuthTransportCookie,
} from "@/lib/oauth-transport";
import { readWizardReturnCookie } from "@/lib/oauth-pfm-return";
import { isReviewer } from "@/lib/feature-flags";
import {
  syncAllGroupInspirationsForCreator,
  syncBrandInspirationForCreator,
} from "@/lib/brand-inspiration";
import { dedupeConnectedAccounts } from "@/lib/connected-account/dedupe";
import { retireMatchingPublicHandleAfterConnect } from "@/lib/connected-account/public-handle-upgrade";
import { findConflictingClaim } from "@/lib/connected-account/claim-guard";
import { recordFingerprintAndEnforce } from "@/lib/connected-account/trial-fingerprint";
import { withRouteAlerts } from "@/lib/alerts/wrappers";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { reconcileConnectedAccountsIntoPopularCreators } from "@/lib/inspiration/connected-account-popular-sync";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

const TIKTOK_TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/";
const TIKTOK_USER_URL = "https://open.tiktokapis.com/v2/user/info/";

/**
 * Wizard-aware failure redirect. Account-level wizard connects carry a validated
 * wizard_return cookie — route FAILURES back to the wizard WITH the error code
 * (matching the post-for-me failUrl pattern) so a mobile / popup-blocked creator
 * sees why and can retry inline, instead of being ejected to /accounts (P2-2).
 * Campaign / non-wizard connects have no cookie → default /accounts, unchanged.
 * The cookie is re-validated against the strict allow-list at read time (no open
 * redirect). Clears the one-shot cookie either way.
 */
function tiktokFail(req: NextRequest, reason: string): import("next/server").NextResponse {
  logOAuthFailure({ branch: branchForReason(reason), platform: "tiktok", reason });
  const base = readWizardReturnCookie(req) ?? ACCOUNTS_SURFACE_PATH;
  const sep = base.includes("?") ? "&" : "?";
  const res = popupCloseOrRedirect(
    req,
    `${process.env.NEXTAUTH_URL}${base}${sep}error=${encodeURIComponent(reason)}`,
    "tiktok",
    false,
  );
  res.cookies.delete("wizard_return");
  return res;
}

export const GET = withRouteAlerts(
  {
    source: ALERT_SOURCES.API_OAUTH_TIKTOK,
    code: ALERT_CODES.OAUTH_TOKEN_EXCHANGE_FAILED,
  },
  tiktokCallbackHandler,
);

async function tiktokCallbackHandler(req: NextRequest) {
  // TikTok domain verification — serve verification token when no OAuth params present
  const { searchParams } = new URL(req.url);
  if (!searchParams.get("code") && !searchParams.get("error")) {
    return new Response(
      "tiktok-developers-site-verification=Dy8e04aDLfou5IMrfuZrNLAXUU4mCZCi",
      { headers: { "Content-Type": "text/plain" } }
    );
  }

  const { session, userId, error } = await requireSession();
  if (error) {
    // Session absent → degrade gracefully (transport-aware) instead of the old
    // bare JSON 401 that stranded the popup/tab. Resume the SAME connect:
    // campaignId rides in the OAuth state (nonce:campaignId).
    const stateForResume = searchParams.get("state");
    const resumeCampaignId = stateForResume?.includes(":")
      ? stateForResume.split(":").slice(1).join(":")
      : null;
    return sessionExpiredResponse(
      req,
      "tiktok",
      buildOAuthResumePath("tiktok", resumeCampaignId, readOAuthTransportCookie(req)),
    );
  }

  // A callback ARRIVED — clears the connect-start marker regardless of outcome
  // (see lib/oauth-connect-start).
  await consumeConnectStart(userId!, "TIKTOK");

  // Defense in depth: only reviewers reach this direct callback.
  // USER and ADMIN are routed to /api/oauth/post-for-me/callback.
  const adminRole = (session?.user as { adminRole?: string } | undefined)?.adminRole;
  const email = session?.user?.email ?? null;
  if (!isReviewer(adminRole)) {
    console.warn(
      "[tiktok/callback] non-admin landed on direct callback; redirecting",
      { userId, email },
    );
    return tiktokFail(req, "provider_mismatch");
  }

  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const errorParam = searchParams.get("error");

  // Verify OAuth state nonce to prevent CSRF
  const nonceValid = await verifyOAuthNonce(userId!, state);
  console.log("[tiktok/callback] nonceValid:", nonceValid, "state:", state, "userId:", userId);
  if (!nonceValid) {
    return tiktokFail(req, "invalid_state");
  }

  // Extract campaignId from the state param (format: "nonce:campaignId" or just "nonce")
  const campaignId = state?.includes(":") ? state!.split(":").slice(1).join(":") : null;
  console.log("[tiktok/callback] campaignId:", campaignId);

  if (errorParam || !code) {
    return tiktokFail(req, "tiktok_denied");
  }

  requireDefined(code, 'OAuth authorization code');
  requireDefined(userId, 'authenticated session');

  try {
    // Retrieve the PKCE code_verifier stored during OAuth initiation, keyed by
    // the per-flow nonce (segment 0 of state — the same value verifyOAuthNonce
    // checked above, so state is non-null here).
    const flowNonce = (state ?? "").split(":")[0];
    const codeVerifier = await consumePkceVerifier(userId!, flowNonce);

    const tokenParams: Record<string, string> = {
      client_key: process.env.TIKTOK_CLIENT_KEY!,
      client_secret: process.env.TIKTOK_CLIENT_SECRET!,
      code,
      grant_type: "authorization_code",
      redirect_uri: `${process.env.NEXTAUTH_URL}/api/oauth/tiktok/callback`,
    };
    if (codeVerifier) tokenParams.code_verifier = codeVerifier;

    const tokenRes = await axios.post(
      TIKTOK_TOKEN_URL,
      new URLSearchParams(tokenParams),
      { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
    );

    const { access_token, refresh_token, expires_in, open_id } = tokenRes.data;

    // Fetch profile fields. With user.info.profile + user.info.stats scopes
    // we get the actual @handle, display name, avatar, bio, and stats.
    // Older accounts that authorized before these scopes were added will
    // still get display_name/avatar from user.info.basic — username falls
    // back to a slugified display name.
    const userRes = await axios.get(TIKTOK_USER_URL, {
      params: {
        fields:
          "open_id,union_id,display_name,username,avatar_url,avatar_large_url,bio_description,follower_count,following_count,likes_count,video_count",
      },
      headers: { Authorization: `Bearer ${access_token}` },
    });

    const userData = userRes.data.data?.user ?? {};
    const displayName: string | null =
      typeof userData.display_name === "string" && userData.display_name.length > 0
        ? userData.display_name
        : null;
    // Username (@handle) prefers the API field but falls back to a
    // slugified display name if the user authorized before user.info.profile
    // was requested. Slug never has spaces, so the @-prefix on the card
    // looks correct either way.
    const apiUsername: string | null =
      typeof userData.username === "string" && userData.username.length > 0
        ? userData.username
        : null;
    const username: string =
      apiUsername ??
      (displayName
        ? displayName
            .toLowerCase()
            .replace(/[^a-z0-9._]+/g, "")
            .slice(0, 24) || "tiktok-user"
        : "tiktok-user");
    const avatarUrl: string | null =
      typeof userData.avatar_large_url === "string"
        ? userData.avatar_large_url
        : typeof userData.avatar_url === "string"
          ? userData.avatar_url
          : null;
    const bio: string | null =
      typeof userData.bio_description === "string" && userData.bio_description.length > 0
        ? userData.bio_description
        : null;
    const followersCount: number | null =
      typeof userData.follower_count === "number" ? userData.follower_count : null;
    const followsCount: number | null =
      typeof userData.following_count === "number" ? userData.following_count : null;
    const mediaCount: number | null =
      typeof userData.video_count === "number" ? userData.video_count : null;

    const encryptedAccessToken = encrypt(access_token);
    const encryptedRefreshToken = refresh_token ? encrypt(refresh_token) : null;

    // IDOR guard: `campaignId` rides in the OAuth `state` (user-influenced).
    // Only honor it if the campaign belongs to THIS user, else drop it — an
    // account must never be attachable to someone else's campaign.
    //
    // The same helper ALSO drops the binding when the campaign is BOOSTED: a
    // boosted campaign's posting account is bound by an admin, not by the
    // creator (lib/connected-account/admin-connect-policy.ts). On a NORMAL
    // campaign — which is every campaign in production — it issues the same
    // single ownership query this replaced and returns the same answer.
    const ownedCampaignId = await creatorBindableCampaignId(campaignId, userId!);

    // One-account-per-user: block if this TikTok account is already connected
    // (live) to a DIFFERENT RippleUGC user — they must disconnect it there
    // first. Reconnects by the same user pass (the check excludes userId).
    const claimConflict = await findConflictingClaim({
      platform: "TIKTOK",
      platformUserId: open_id,
      userId: userId!,
    });
    if (claimConflict) {
      return tiktokFail(req, "account_in_use");
    }

    await prisma.connectedAccount.upsert({
      where: {
        userId_platform_platformUserId: {
          userId: userId!,
          platform: "TIKTOK",
          platformUserId: open_id,
        },
      },
      create: {
        userId: userId!,
        platform: "TIKTOK",
        platformUserId: open_id,
        username,
        displayName,
        profilePictureUrl: avatarUrl,
        biography: bio,
        followersCount,
        followsCount,
        mediaCount,
        profileSyncedAt: new Date(),
        accessToken: encryptedAccessToken,
        refreshToken: encryptedRefreshToken,
        tokenExpiresAt: addSeconds(new Date(), expires_in),
        provider: "TIKTOK_DIRECT",
        ...(ownedCampaignId ? { campaignId: ownedCampaignId } : {}),
      },
      update: {
        username,
        displayName,
        profilePictureUrl: avatarUrl,
        biography: bio,
        followersCount,
        followsCount,
        mediaCount,
        profileSyncedAt: new Date(),
        accessToken: encryptedAccessToken,
        refreshToken: encryptedRefreshToken,
        tokenExpiresAt: addSeconds(new Date(), expires_in),
        disconnectedAt: null,
        provider: "TIKTOK_DIRECT",
        campaignId: ownedCampaignId ?? undefined,
      },
    });

    // Fire-and-forget initial sync of all TikTok posts
    const savedAccount = await prisma.connectedAccount.findFirst({
      where: { userId: userId!, platform: "TIKTOK", platformUserId: open_id },
    });

    // Merge any stale TikTok rows for this user that share the same handle
    // as the canonical row. Reconnects sometimes mint a new platformUserId
    // (open_id) for the same human, which leaves two cards for one handle.
    // Match is on username so legitimate multi-account setups stay intact.
    if (savedAccount) {
      const dedupe = await dedupeConnectedAccounts(
        userId!,
        "TIKTOK",
        savedAccount.id,
        savedAccount.username,
      );
      if (dedupe.removedAccountIds.length > 0) {
        console.log(
          "[tiktok/callback] deduped stale rows:",
          dedupe.removedAccountIds,
          "rePointed:",
          dedupe.rePointed,
        );
      }

      // A tracking-only row a coach added for this @handle retires now that
      // the student logged in (D10). Only TikTok's real `username` counts: the
      // display-name slug fallback above is not a handle. Best effort.
      await retireMatchingPublicHandleAfterConnect({
        userId: userId!,
        platform: "TIKTOK",
        username: apiUsername,
        loginAccountId: savedAccount.id,
      });
    }

    if (savedAccount) {
      // Fire-and-forget: popular-creators corpus reconciliation (owner
      // ruling 2026-07-23) — the "immediate hook" so this account's handle
      // joins the corpus right away instead of waiting for the next
      // daily-sync tick. See lib/inspiration/connected-account-popular-sync.ts.
      reconcileConnectedAccountsIntoPopularCreators({
        connectedAccountId: savedAccount.id,
      }).catch((err) =>
        console.error(
          "[tiktok/callback] reconcileConnectedAccountsIntoPopularCreators failed:",
          err instanceof Error ? err.message : String(err),
        ),
      );

      // Use `after()` so the serverless function stays alive until the
      // sync finishes. Fire-and-forget here got killed mid-loop by
      // Vercel's function termination — only 2-3 posts would sync.
      after(async () => {
        try {
          // force=true so reconnect resyncs every video (bypasses the
          // freeze that throttles periodic Sync & Refresh calls).
          await syncTikTokPosts(savedAccount.id, access_token, {
            force: true,
          });
          await migrateLinksAfterReconnect(userId!, savedAccount.id);
          await matchQueue.add(
            "match-after-oauth",
            { userId: userId! },
            { jobId: matchJobId(userId) },
          );
        } catch (err: unknown) {
          console.error(
            "[tiktok/callback] Initial sync or match trigger failed:",
            err instanceof Error ? err.message : String(err),
          );
        }
      });

      // Propagate the newly-connected account to every brand this creator
      // belongs to. Background work, never block OAuth success.
      after(async () => {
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
            "[tiktok/callback] Brand inspiration sync failed:",
            err instanceof Error ? err.message : String(err),
          );
        }
      });
    }

    // Anti-trial-recycle: record the fingerprint; if this social account was
    // recycled from a non-paying account, the connecting account is dropped to
    // FREE. Connect still succeeds — we just surface a notice.
    const { recycled } = await recordFingerprintAndEnforce({
      platform: "TIKTOK",
      platformUserId: open_id,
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
      : ownedCampaignId
        ? `/campaigns/${ownedCampaignId}`
        : wizardReturn ?? ACCOUNTS_SURFACE_PATH;
    const successSep = successBase.includes("?") ? "&" : "?";
    const redirect = recycled
      ? `${successBase}${successSep}success=tiktok&notice=trial_recycled`
      : `${successBase}${successSep}success=tiktok`;
    const res = popupCloseOrRedirect(
      req,
      `${process.env.NEXTAUTH_URL}${redirect}`,
      "tiktok",
      true,
    );
    res.cookies.delete("wizard_return");
    return res;
  } catch (err: unknown) {
    const axErr = isAxiosError(err) ? err : null;
    const detail = axErr?.response?.data?.error_description
      ?? axErr?.response?.data?.message
      ?? (err instanceof Error ? err.message : "Unknown error");
    console.error("[tiktok/callback]", detail, axErr?.response?.data ?? err);
    return tiktokFail(req, "tiktok_failed");
  }
}
