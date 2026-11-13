/**
 * GET /api/oauth/instagram/callback
 *
 * Instagram API with Instagram Login — OAuth callback.
 *
 * Flow:
 *   1. Verify session + nonce (CSRF).
 *   2. Exchange `code` for short-lived IG access token (returns user_id too).
 *   3. Exchange short-lived → long-lived (60 day) IG token.
 *   4. Fetch IG username via graph.instagram.com.
 *   5. Upsert ConnectedAccount + fire-and-forget profile/post sync.
 *
 * No FB Page picker — Instagram returns the IG User ID directly.
 */
import { NextRequest, NextResponse, after } from "next/server";
import axios, { isAxiosError } from "axios";
import { addSeconds } from "date-fns";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encrypt";
import { requireSession } from "@/lib/session";
import { consumeConnectStart } from "@/lib/oauth-connect-start";
import { verifyOAuthNonce } from "@/lib/oauth-state";
import { creatorBindableCampaignId } from "@/lib/connected-account/admin-connect";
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
import { syncInstagramPosts } from "@/lib/sync/instagram-sync";
import { syncProfileForAccount } from "@/lib/instagram/profile";
import { matchQueue, matchJobId } from "@/lib/queue";
import { migrateLinksAfterReconnect } from "@/lib/matching/migrate-links";
import {
  syncAllGroupInspirationsForCreator,
  syncBrandInspirationForCreator,
} from "@/lib/brand-inspiration";
import { dedupeConnectedAccounts } from "@/lib/connected-account/dedupe";
import { retireMatchingPublicHandleAfterConnect } from "@/lib/connected-account/public-handle-upgrade";
import { reconcileConnectedAccountsIntoPopularCreators } from "@/lib/inspiration/connected-account-popular-sync";
import { withRouteAlerts } from "@/lib/alerts/wrappers";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

const IG_SHORT_TOKEN_URL = "https://api.instagram.com/oauth/access_token";
const IG_LONG_TOKEN_URL = "https://graph.instagram.com/access_token";
const IG_GRAPH = "https://graph.instagram.com";
const REQUEST_TIMEOUT_MS = 15_000;

interface ShortTokenResponse {
  access_token?: unknown;
  user_id?: unknown;
  permissions?: unknown;
}

interface LongTokenResponse {
  access_token?: unknown;
  token_type?: unknown;
  expires_in?: unknown;
}

interface UsernameResponse {
  username?: unknown;
  id?: unknown;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
  return null;
}

function redirectFail(req: NextRequest, reason: string): NextResponse {
  logOAuthFailure({ branch: branchForReason(reason), platform: "instagram", reason });
  // Account-level wizard connects carry a validated wizard_return cookie — send
  // FAILURES back to the wizard WITH the error code (matching the post-for-me
  // failUrl pattern) so a mobile / popup-blocked creator sees why and can retry
  // inline, instead of being ejected to /accounts (P2-2). Campaign / non-wizard
  // connects have no cookie → default /accounts, byte-identical to before. The
  // cookie is re-validated against the strict allow-list at read time, so no
  // open redirect. Clear the one-shot cookie either way.
  const base = readWizardReturnCookie(req) ?? ACCOUNTS_SURFACE_PATH;
  const sep = base.includes("?") ? "&" : "?";
  const res = popupCloseOrRedirect(
    req,
    `${process.env.NEXTAUTH_URL}${base}${sep}error=${encodeURIComponent(reason)}`,
    "instagram",
    false,
  );
  res.cookies.delete("wizard_return");
  return res;
}

function redirectSuccess(
  req: NextRequest,
  campaignId: string | null,
): NextResponse {
  // Account-level connect may carry a validated wizard return (join wizard's
  // inline connect); campaign connects always return to the campaign (P2-1).
  const base = campaignId
    ? `/campaigns/${campaignId}`
    : readWizardReturnCookie(req) ?? ACCOUNTS_SURFACE_PATH;
  const sep = base.includes("?") ? "&" : "?";
  const res = popupCloseOrRedirect(
    req,
    `${process.env.NEXTAUTH_URL}${base}${sep}success=instagram`,
    "instagram",
    true,
  );
  res.cookies.delete("wizard_return");
  return res;
}

function logSafeError(step: string, err: unknown): void {
  if (isAxiosError(err)) {
    const detail =
      (err.response?.data as { error?: { message?: string } } | undefined)
        ?.error?.message ??
      (err.response?.data as { error_message?: string } | undefined)
        ?.error_message ??
      err.message;
    const status = err.response?.status ?? "unknown";
    const safeParams = { ...(err.config?.params ?? {}) } as Record<
      string,
      unknown
    >;
    delete safeParams.client_secret;
    delete safeParams.access_token;
    delete safeParams.code;
    console.error(
      `[ig-oauth/callback] step=${step} HTTP ${status} detail=${detail}`,
    );
    console.error(
      `[ig-oauth/callback] request URL: ${err.config?.url ?? ""}`,
    );
    console.error(
      `[ig-oauth/callback] request params (sanitized):`,
      JSON.stringify(safeParams),
    );
    return;
  }
  console.error(
    `[ig-oauth/callback] step=${step}`,
    err instanceof Error ? err.message : String(err),
  );
}

async function exchangeCodeForShortToken(
  code: string,
): Promise<{ shortToken: string; igUserId: string }> {
  const form = new URLSearchParams({
    client_id: process.env.INSTAGRAM_APP_ID!,
    client_secret: process.env.INSTAGRAM_APP_SECRET!,
    grant_type: "authorization_code",
    redirect_uri: `${process.env.NEXTAUTH_URL}/api/oauth/instagram/callback`,
    code,
  });
  // Get raw text — IG user IDs are 17-digit numbers (e.g. 17841405822304914)
  // that exceed JavaScript's MAX_SAFE_INTEGER (~9e15). If we let axios run
  // JSON.parse, the user_id loses precision and graph.instagram.com 404s on
  // the wrong ID. Parse manually with a regex that preserves the original
  // digits as a string regardless of whether IG quotes the number.
  const res = await axios.post<string>(IG_SHORT_TOKEN_URL, form.toString(), {
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    timeout: REQUEST_TIMEOUT_MS,
    transformResponse: [(data: unknown) => (typeof data === "string" ? data : "")],
  });
  const raw = typeof res.data === "string" ? res.data : "";
  const userIdMatch = raw.match(/"user_id"\s*:\s*"?(\d+)"?/);
  const tokenMatch = raw.match(/"access_token"\s*:\s*"([^"]+)"/);
  const igUserId = userIdMatch ? userIdMatch[1] : null;
  const shortToken = tokenMatch ? tokenMatch[1] : null;
  if (!shortToken) {
    console.error(
      "[ig-oauth/callback] short-token response missing access_token. raw:",
      raw.slice(0, 200),
    );
    throw new Error("Empty short-lived access_token in response");
  }
  if (!igUserId) {
    console.error(
      "[ig-oauth/callback] short-token response missing user_id. raw:",
      raw.slice(0, 200),
    );
    throw new Error("Missing user_id in short-token response");
  }
  return { shortToken, igUserId };
}

async function exchangeShortForLongToken(
  shortToken: string,
): Promise<{ token: string; expiresIn: number }> {
  const res = await axios.get<LongTokenResponse>(IG_LONG_TOKEN_URL, {
    params: {
      grant_type: "ig_exchange_token",
      client_secret: process.env.INSTAGRAM_APP_SECRET!,
      access_token: shortToken,
    },
    timeout: REQUEST_TIMEOUT_MS,
  });
  const token = asString(res.data.access_token);
  if (!token) throw new Error("Empty long-lived access_token in response");
  // Long-lived IG tokens are 60 days = 5_184_000s; default if missing.
  const expiresIn = asNumber(res.data.expires_in) ?? 60 * 24 * 60 * 60;
  return { token, expiresIn };
}

async function fetchIgUsername(
  igUserId: string,
  longToken: string,
): Promise<string> {
  const res = await axios.get<UsernameResponse>(
    `${IG_GRAPH}/${encodeURIComponent(igUserId)}`,
    {
      params: { fields: "username", access_token: longToken },
      timeout: REQUEST_TIMEOUT_MS,
    },
  );
  const username = asString(res.data.username);
  if (!username) throw new Error("graph.instagram.com did not return username");
  return username;
}

export const GET = withRouteAlerts(
  {
    source: ALERT_SOURCES.API_OAUTH_INSTAGRAM,
    code: ALERT_CODES.OAUTH_TOKEN_EXCHANGE_FAILED,
  },
  igCallbackHandler,
);

async function igCallbackHandler(req: NextRequest): Promise<NextResponse> {
  // If session expired during the OAuth flow, redirect the popup back to
  // /login with a flash message instead of returning raw JSON 401 — which
  // would leave the popup stuck on an unreadable error page.
  const { session, userId, error: sessionError } = await requireSession();
  if (sessionError) {
    console.error(
      "[ig-oauth/callback] Session expired during OAuth flow — popup will redirect to /login",
    );
    // Transport-aware graceful exit: redirect ⇒ 302 /login (resume), popup ⇒
    // session_expired bridge. Honors a wizard return for the visible-error base,
    // and resumes the SAME connect (campaignId rides in the OAuth state).
    const stateForResume = new URL(req.url).searchParams.get("state");
    const resumeCampaignId = stateForResume?.includes(":")
      ? stateForResume.split(":").slice(1).join(":")
      : null;
    return sessionExpiredResponse(
      req,
      "instagram",
      buildOAuthResumePath(
        "instagram",
        resumeCampaignId,
        readOAuthTransportCookie(req),
      ),
      { returnBase: readWizardReturnCookie(req) ?? undefined },
    );
  }

  // A callback ARRIVED — that alone, regardless of outcome, means the start
  // was not abandoned. One call site instead of one per terminal branch; a
  // marker left behind is read by the user's NEXT start as `start_no_callback`
  // (see lib/oauth-connect-start).
  await consumeConnectStart(userId!, "INSTAGRAM");

  // Defense in depth: only reviewers should land here. USER/ADMIN are
  // routed to /api/oauth/post-for-me/callback at OAuth-start time, but
  // if someone replays a stale URL we reject the direct callback to
  // prevent creating META_DIRECT accounts they can't actually post from.
  const adminRole = (session?.user as { adminRole?: string } | undefined)?.adminRole;
  const email = session?.user?.email ?? null;
  if (!isReviewer(adminRole)) {
    console.warn(
      "[ig-oauth/callback] non-admin landed on direct callback; redirecting",
      { userId, email },
    );
    return redirectFail(req, "provider_mismatch");
  }

  const { searchParams } = new URL(req.url);
  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const errorParam = searchParams.get("error");

  const nonceValid = await verifyOAuthNonce(userId!, state);
  if (!nonceValid) {
    return redirectFail(req, "invalid_state");
  }

  const campaignId = state?.includes(":")
    ? state.split(":").slice(1).join(":") || null
    : null;

  if (errorParam || !code) {
    console.error(
      "[ig-oauth/callback] denied or no code; errorParam:",
      errorParam,
    );
    return redirectFail(req, "instagram_denied");
  }

  try {
    const { shortToken, igUserId } = await exchangeCodeForShortToken(code);
    const { token: longToken, expiresIn } =
      await exchangeShortForLongToken(shortToken);
    const username = await fetchIgUsername(igUserId, longToken);

    const encryptedToken = encrypt(longToken);
    const tokenExpiresAt = addSeconds(new Date(), expiresIn);

    // IDOR guard: `campaignId` rides in the OAuth `state`, which the user
    // influences. Only honor it if the campaign belongs to THIS user —
    // otherwise drop it so an account can never be attached to someone else's
    // campaign (the YouTube/PFM callbacks already validate ownership).
    //
    // The same helper ALSO drops the binding when the campaign is BOOSTED: a
    // boosted campaign's posting account is bound by an admin, not by the
    // creator (lib/connected-account/admin-connect-policy.ts). On a NORMAL
    // campaign — which is every campaign in production — it issues the same
    // single ownership query this replaced and returns the same answer.
    const ownedCampaignId = await creatorBindableCampaignId(campaignId, userId!);

    // One-account-per-user: block if this Instagram account is already
    // connected (live) to a DIFFERENT RippleUGC user — they must disconnect it
    // there first. Reconnects by the same user pass (check excludes userId).
    const claimConflict = await findConflictingClaim({
      platform: "INSTAGRAM",
      platformUserId: igUserId,
      userId: userId!,
    });
    if (claimConflict) {
      return redirectFail(req, "account_in_use");
    }

    const account = await prisma.connectedAccount.upsert({
      where: {
        userId_platform_platformUserId: {
          userId: userId!,
          platform: "INSTAGRAM",
          platformUserId: igUserId,
        },
      },
      create: {
        userId: userId!,
        platform: "INSTAGRAM",
        platformUserId: igUserId,
        username,
        accessToken: encryptedToken,
        tokenExpiresAt,
        provider: "META_DIRECT",
        ...(ownedCampaignId ? { campaignId: ownedCampaignId } : {}),
      },
      update: {
        username,
        accessToken: encryptedToken,
        tokenExpiresAt,
        disconnectedAt: null,
        provider: "META_DIRECT",
        ...(ownedCampaignId ? { campaignId: ownedCampaignId } : {}),
      },
    });

    // A tracking-only row a coach added for this @handle retires now that the
    // student logged in (D10). Best effort: never throws, never fails the connect.
    await retireMatchingPublicHandleAfterConnect({
      userId: userId!,
      platform: "INSTAGRAM",
      username,
      loginAccountId: account.id,
    });

    // Merge any stale IG rows for this user that share the same handle as
    // the canonical row. Reconnects can mint a new platformUserId in edge
    // cases (app re-config, account migration), leaving duplicate cards.
    // Match is on username so legit multi-account setups stay intact.
    const dedupe = await dedupeConnectedAccounts(
      userId!,
      "INSTAGRAM",
      account.id,
      account.username,
    );
    if (dedupe.removedAccountIds.length > 0) {
      console.log(
        "[ig-oauth/callback] deduped stale rows:",
        dedupe.removedAccountIds,
        "rePointed:",
        dedupe.rePointed,
      );
    }

    // Fire-and-forget: profile sync
    syncProfileForAccount(account.id).catch((err) =>
      console.error(
        "[ig-oauth/callback] syncProfileForAccount failed:",
        err instanceof Error ? err.message : String(err),
      ),
    );

    // Fire-and-forget: popular-creators corpus reconciliation (owner ruling
    // 2026-07-23) — the "immediate hook" so this account's handle joins the
    // corpus right away instead of waiting for the next daily-sync tick. See
    // lib/inspiration/connected-account-popular-sync.ts.
    reconcileConnectedAccountsIntoPopularCreators({
      connectedAccountId: account.id,
    }).catch((err) =>
      console.error(
        "[ig-oauth/callback] reconcileConnectedAccountsIntoPopularCreators failed:",
        err instanceof Error ? err.message : String(err),
      ),
    );

    // Run sync after the response is sent, but keep the serverless
    // function alive until it finishes. Without `after()`, Vercel kills
    // the function when the OAuth redirect response is returned, which
    // truncates `syncInstagramPosts` partway through the post loop —
    // the user only sees 2-3 posts synced even though their IG account
    // has many more. With `after()`, the function lives until the
    // background work completes (capped at Vercel's max function
    // duration, currently 5 min on Pro).
    after(async () => {
      try {
        // force=true so reconnect resyncs every post (bypasses the
        // freeze that throttles periodic Sync & Refresh calls). Users
        // who disconnect + reconnect expect a clean state.
        await syncInstagramPosts(account.id, igUserId, longToken, {
          force: true,
        });
        await migrateLinksAfterReconnect(userId!, account.id);
        await matchQueue.add(
          "match-after-oauth",
          { userId: userId! },
          { jobId: matchJobId(userId) },
        );
      } catch (err: unknown) {
        console.error(
          "[ig-oauth/callback] Initial post sync or match failed:",
          err instanceof Error ? err.message : String(err),
        );
      }
    });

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
          "[ig-oauth/callback] Brand inspiration sync failed:",
          err instanceof Error ? err.message : String(err),
        );
      }
    });

    // Anti-trial-recycle: record the fingerprint; if recycled from a non-paying
    // account, the connecting account is dropped to FREE (connect still succeeds).
    const { recycled } = await recordFingerprintAndEnforce({
      platform: "INSTAGRAM",
      platformUserId: igUserId,
      userId: userId!,
    });
    if (recycled) {
      // Recycled is STILL a success — honor the validated wizard return so an
      // account-level wizard connect lands back in the wizard, not /accounts
      // (P2-1). The trial notice belongs on the wizard/accounts, never a
      // campaign page, so recycled never uses ownedCampaignId (matching the
      // prior always-/accounts behaviour for non-wizard connects). Clear cookie.
      const base = readWizardReturnCookie(req) ?? ACCOUNTS_SURFACE_PATH;
      const sep = base.includes("?") ? "&" : "?";
      const res = popupCloseOrRedirect(
        req,
        `${process.env.NEXTAUTH_URL}${base}${sep}success=instagram&notice=trial_recycled`,
        "instagram",
        true,
      );
      res.cookies.delete("wizard_return");
      return res;
    }
    return redirectSuccess(req, ownedCampaignId);
  } catch (err: unknown) {
    let step = "unknown_step";
    if (isAxiosError(err)) {
      const url = err.config?.url ?? "";
      if (url === IG_SHORT_TOKEN_URL) step = "short_token_exchange";
      else if (url === IG_LONG_TOKEN_URL) step = "long_token_exchange";
      else if (url.startsWith(IG_GRAPH)) step = "fetch_username";
    }
    logSafeError(step, err);
    return redirectFail(req, "instagram_failed");
  }
}
