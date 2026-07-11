/**
 * Shared Post for Me account reconciliation.
 *
 * Pulls EVERY PFM social account for a user (by external_id = userId) and
 * upserts a ConnectedAccount row for each, keyed by the platform's user_id.
 *
 * This is the single source of truth for PFM account binding. Both the
 * sync-from-pfm route and the OAuth callback call it — previously the
 * callback used `findRecentSocialAccount`, which picked "the newest"
 * account by sorting `spc_*` ids lexicographically. That assumption is
 * false (PFM ids are random), so connecting a 2nd account could bind the
 * WRONG one — hijacking an existing account's campaign + username. Pulling
 * ALL accounts and upserting by user_id removes the guess entirely.
 *
 * Guarantees:
 *  - Keyed by `userId_platform_platformUserId` — each PFM account maps to
 *    exactly one row; re-running is idempotent.
 *  - Adopt-only campaignId: a campaign is attached only to a NEW row or an
 *    ORPHANED existing row (campaignId == null) — never moves an account
 *    already on a campaign.
 *  - One-per-platform-per-campaign: if the target campaign already has an
 *    active account on that platform, the new account stays orphaned.
 *  - TikTok `username` is updated only from handle-shaped PFM data; PFM's
 *    display_name is stored separately and manual @handle overrides survive
 *    when PFM does not provide a real handle.
 */
import { after } from "next/server";
import axios from "axios";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encrypt";
import { matchQueue, matchJobId } from "@/lib/queue";
import { checkRateLimit } from "@/lib/rate-limit";
import { postForMeProvider } from "@/lib/providers/post-for-me";
import { syncFollowerCount } from "@/lib/sync/follower-sync";
import type { ConnectedAccount, Platform } from "@prisma/client";

interface PfmSocialAccount {
  id: string;
  platform: string;
  username?: string | null;
  user_id?: string | null;
  profile_photo_url?: string | null;
  external_id?: string | null;
  status?: "connected" | "disconnected";
  access_token_expires_at?: string | null;
  metadata?: unknown;
}

const PLATFORM_SLUG_TO_ENUM: Record<string, Platform> = {
  instagram: "INSTAGRAM",
  tiktok: "TIKTOK",
  youtube: "YOUTUBE",
  facebook: "FACEBOOK",
};


export interface PfmAccountProfile {
  id: string;
  username?: string | null;
  metadata?: unknown;
}

const TIKTOK_HANDLE_RE = /^[A-Za-z0-9._]{2,24}$/;
const TIKTOK_HANDLE_KEYS = new Set([
  "handle",
  "username",
  "uniqueid",
  "unique_id",
  "displayid",
  "display_id",
]);

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function normalizeTikTokHandleCandidate(value: unknown): string | null {
  const raw = nonEmptyString(value);
  if (!raw) return null;
  const handle = raw.replace(/^@+/, "").trim();
  return TIKTOK_HANDLE_RE.test(handle) ? handle : null;
}

function findTikTokHandleInMetadata(value: unknown, depth = 0): string | null {
  if (!value || typeof value !== "object" || depth > 3) return null;
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    const normalizedKey = key.toLowerCase().replace(/[^a-z0-9_]/g, "");
    if (TIKTOK_HANDLE_KEYS.has(normalizedKey)) {
      const handle = normalizeTikTokHandleCandidate(nested);
      if (handle) return handle;
    }
    const handle = findTikTokHandleInMetadata(nested, depth + 1);
    if (handle) return handle;
  }
  return null;
}

function extractTikTokHandle(sa: PfmAccountProfile): string | null {
  const metadataHandle = findTikTokHandleInMetadata(sa.metadata);
  if (metadataHandle) return metadataHandle;

  const username = nonEmptyString(sa.username);
  return username?.startsWith("@")
    ? normalizeTikTokHandleCandidate(username)
    : null;
}

function fallbackUsername(sa: PfmAccountProfile): string {
  return sa.id.slice(0, 16);
}

/** Resolve the @handle to store for a PFM account row. */
export function resolvePfmStoredUsername(
  sa: PfmAccountProfile,
  platform: Platform,
  existingUsername?: string | null,
): string {
  if (platform !== "TIKTOK") {
    return nonEmptyString(sa.username) ?? fallbackUsername(sa);
  }

  const handle = extractTikTokHandle(sa);
  if (handle) return handle;

  const existingHandle = normalizeTikTokHandleCandidate(existingUsername);
  return existingHandle ?? fallbackUsername(sa);
}

/** TikTok display name from PFM (distinct from the @handle). */
export function resolvePfmStoredDisplayName(
  sa: PfmAccountProfile,
  platform: Platform,
): string | null {
  return platform === "TIKTOK" ? nonEmptyString(sa.username) : null;
}

export interface ReconciledRow {
  id: string;
  platform: Platform;
  username: string;
}

export interface ReconcileResult {
  created: ReconciledRow[];
  updated: ReconciledRow[];
  pfmCount: number;
  /**
   * For a typed connect (connectedPlatform set): did PFM actually return an
   * account on the platform the user clicked? false means the connect linked
   * a DIFFERENT platform (e.g. clicked TikTok but only a YouTube channel came
   * back because a Google account was signed into the browser) — the caller
   * should surface a "wrong account / no <platform> linked" message instead of
   * a false success. Always false for passive reconcile (connectedPlatform
   * null), where no specific platform was requested.
   */
  requestedPlatformPresent: boolean;
}

/**
 * Reconcile all of a user's PFM accounts into ConnectedAccount rows.
 *
 * @param userId           our user id (PFM external_id)
 * @param attachCampaignId a campaign id (already verified to belong to the
 *                         user) to attach new/orphaned accounts to, or null
 *                         for passive reconciliation that never writes
 *                         campaignId.
 *
 * Must be called from within a request handler — it uses next/server
 * `after()` to schedule the post-response feed sync + match job.
 */
export async function reconcilePfmAccounts(args: {
  userId: string;
  attachCampaignId: string | null;
  /**
   * The platform the user just went through the connect flow for (from the
   * OAuth callback). When set, a NEWLY-connected account on this platform wins
   * the campaign slot — even if an older account already holds it. Without
   * this, a user with multiple accounts on a platform who picks a different
   * one in PFM's chooser stays bound to the OLD account, because reconcile
   * otherwise keeps the existing campaign account and orphans the new pick.
   */
  connectedPlatform?: Platform | null;
  /**
   * When set (non-empty), only upsert these PFM account ids (list fetch
   * still drives disconnect healing). This is also the ONLY evidence strong
   * enough to clear `needsReauthAt` (see the clear-gate comment below) — it
   * comes from PFM's OAuth-callback redirect, i.e. genuine proof that THIS
   * exact account was just re-authenticated, not merely that some account on
   * the clicked platform happens to still be in PFM's list.
   */
  providerAccountIds?: string[];
}): Promise<ReconcileResult> {
  const { userId, attachCampaignId, connectedPlatform = null, providerAccountIds } = args;

  const apiKey = process.env.POST_FOR_ME_API_KEY;
  if (!apiKey) {
    throw new Error("POST_FOR_ME_API_KEY is not configured");
  }
  const base = process.env.POST_FOR_ME_API_BASE ?? "https://api.postforme.dev";

  // Pull ALL connected PFM accounts for this user. PFM filters server-side
  // by external_id; default page size (50) is ample per creator.
  const res = await axios.get<{ data?: PfmSocialAccount[] }>(
    `${base}/v1/social-accounts`,
    {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      params: { external_id: userId, status: "connected" },
      timeout: 30_000,
    },
  );

  const allPfmAccounts = res.data?.data ?? [];
  const upsertFilter =
    providerAccountIds && providerAccountIds.length > 0
      ? new Set(providerAccountIds)
      : null;
  const pfmAccounts = upsertFilter
    ? allPfmAccounts.filter((sa) => upsertFilter.has(sa.id))
    : allPfmAccounts;
  // Genuine per-account reconnect evidence: the caller (OAuth callback) named
  // the EXACT PFM account id(s) it just walked through auth for, so pfmAccounts
  // above is already narrowed to only those. Bare `connectedPlatform` match is
  // NOT sufficient evidence on its own — see the needsReauthAt clear-gate below.
  const reconnectIdentityConfirmed = upsertFilter !== null;
  if (upsertFilter && pfmAccounts.length === 0) {
    console.warn(
      "[pfm-reconcile] callback accountIds were not present in PFM list response",
      { userId, providerAccountIds: Array.from(upsertFilter) },
    );
  }
  // Did the connect the user actually clicked yield an account on that
  // platform? Used by the caller to detect a wrong-platform connect (clicked
  // TikTok, only a YouTube channel came back) and show a clear message instead
  // of a false success.
  const requestedPlatformPresent =
    connectedPlatform != null &&
    pfmAccounts.some(
      (sa) => PLATFORM_SLUG_TO_ENUM[sa.platform] === connectedPlatform,
    );

  // DIAGNOSTIC (owner 2026-07-02, "Couldn't link a Facebook Page"): FB connect
  // runs through PFM's shared Meta app, so when a typed FACEBOOK connect yields
  // no facebook account we have no idea WHY. Log exactly what PFM returned so we
  // can tell an empty /me/accounts (no Page admin / dev-mode app → needs PFM
  // White Label) from a wrong-browser-account connect from a slow-ingest race.
  // Cheap; only fires on the failure branch. Read via Vercel runtime logs.
  if (connectedPlatform === "FACEBOOK" && !requestedPlatformPresent) {
    console.warn(
      "[pfm-reconcile] FACEBOOK connect returned no facebook account — " +
        `pfmCount=${pfmAccounts.length} ` +
        `platforms=${JSON.stringify(pfmAccounts.map((sa) => sa.platform))} ` +
        `statuses=${JSON.stringify(pfmAccounts.map((sa) => sa.status))} ` +
        `user=${userId}`,
    );
  }
  const created: ReconciledRow[] = [];
  const updated: ReconciledRow[] = [];
  // Accounts whose feed must be synced after the response — collected so the
  // match job runs only AFTER every sync resolves (cross-feature P1-5).
  const accountsToSync: ConnectedAccount[] = [];
  // Track platforms whose campaign slot a just-connected account has already
  // claimed this run, so only the first new account per platform takes it.
  const claimedPlatforms = new Set<Platform>();

  for (const sa of pfmAccounts) {
    const platform = PLATFORM_SLUG_TO_ENUM[sa.platform];
    if (!platform) continue; // skip unsupported platforms

    // user_id (the platform's IG/TikTok user id) is our platformUserId so
    // the row stays meaningful; sa.id (the PFM handle) → providerAccountId.
    const platformUserId = sa.user_id ?? sa.id;
    const placeholderToken = encrypt(`pfm:${sa.id}`);

    const existing = await prisma.connectedAccount.findUnique({
      where: {
        userId_platform_platformUserId: { userId, platform, platformUserId },
      },
    });

    // One IG + one TikTok per campaign. If the target campaign already has
    // an active account on this platform, don't write campaignId — the new
    // account stays orphaned for the user to assign via the dropdown.
    //
    // REGRESSION FENCE (the wrong-platform connect bug): only ever attach an
    // account to the campaign when it is on the SAME platform the user
    // actually clicked to connect (connectedPlatform). Before the May-2026
    // reconcile rework, the connect callback was hard-scoped to the requested
    // platform — `findRecentSocialAccount(userId, platform)` + `upsert({
    // platform })` — so a TikTok connect could never touch a YouTube account.
    // The rework replaced that with "pull EVERY PFM account and attach any
    // orphan", which let a YouTube channel (authorized via a signed-in Google
    // account during a "TikTok" connect — PFM imports every account the
    // browser session can access) get bound to the campaign. Re-fence it:
    // attaching requires a known connect platform AND a platform match.
    // Passive reconcile (connectedPlatform == null) attaches nothing, exactly
    // as the dedicated passive path always did.
    let canAttach =
      attachCampaignId !== null &&
      connectedPlatform != null &&
      platform === connectedPlatform;
    // A NEWLY-connected account on the just-connected platform is the one the
    // user explicitly chose in PFM's chooser for THIS campaign — it must win
    // the slot over any older account already bound there.
    const isJustConnected =
      !existing &&
      connectedPlatform != null &&
      platform === connectedPlatform &&
      !claimedPlatforms.has(platform);
    if (canAttach && attachCampaignId) {
      const conflict = await prisma.connectedAccount.findFirst({
        where: {
          campaignId: attachCampaignId,
          platform,
          disconnectedAt: null,
          ...(existing?.id ? { NOT: { id: existing.id } } : {}),
        },
        select: { id: true },
      });
      if (conflict) {
        if (isJustConnected) {
          // Move the previously-bound account off this campaign so the
          // just-connected pick takes the slot (it stays connected, just
          // orphaned for reassignment).
          await prisma.connectedAccount.update({
            where: { id: conflict.id },
            data: { campaignId: null },
          });
          claimedPlatforms.add(platform);
        } else {
          canAttach = false;
        }
      } else if (isJustConnected) {
        claimedPlatforms.add(platform);
      }
    }

    const storedUsername = resolvePfmStoredUsername(
      sa,
      platform,
      existing?.username,
    );
    const storedDisplayName = resolvePfmStoredDisplayName(sa, platform);

    const account = await prisma.connectedAccount.upsert({
      where: {
        userId_platform_platformUserId: { userId, platform, platformUserId },
      },
      create: {
        userId,
        platform,
        platformUserId,
        provider: "POST_FOR_ME",
        providerAccountId: sa.id,
        username: storedUsername,
        ...(storedDisplayName ? { displayName: storedDisplayName } : {}),
        profilePictureUrl: sa.profile_photo_url ?? null,
        accessToken: placeholderToken,
        refreshToken: null,
        // tokenExpiresAt stays null for PFM — PFM refreshes the underlying
        // token itself; storing PFM's expiry would falsely read "expired".
        tokenExpiresAt: null,
        ...(canAttach && attachCampaignId
          ? { campaignId: attachCampaignId }
          : {}),
      },
      update: {
        provider: "POST_FOR_ME",
        providerAccountId: sa.id,
        username: storedUsername,
        ...(storedDisplayName ? { displayName: storedDisplayName } : {}),
        profilePictureUrl: sa.profile_photo_url ?? null,
        accessToken: placeholderToken,
        tokenExpiresAt: null,
        disconnectedAt: null,
        // Adopt-only: attach campaignId on update ONLY when the existing
        // row is orphaned. Never move an account already on a campaign.
        ...(canAttach && attachCampaignId && existing?.campaignId == null
          ? { campaignId: attachCampaignId }
          : {}),
        // Clear needsReauthAt (health-sweep #40) ONLY with affirmative,
        // per-ACCOUNT evidence that THIS row was just re-authenticated —
        // never on bare platform-match (verifier finding, PR #782 round 1).
        //
        // Bare `connectedPlatform != null && platform === connectedPlatform`
        // is NOT enough: PFM's /social-accounts list can report an account
        // "status: connected" even though its underlying refresh token is the
        // exact thing that died (the whole bug this column exists to catch —
        // see the comment above). Two concrete ways that bit us:
        //  1. app/campaigns/[id]/page.tsx's popup-closed watchdog calls
        //     POST /api/accounts/sync-from-pfm?...&platform=<P> on EVERY
        //     connect attempt — including one the user CANCELLED without
        //     completing auth. That request reaches this function with
        //     connectedPlatform set but no providerAccountIds (the browser
        //     never learns PFM's account id), so bare platform-match would
        //     clear a still-dead account's flag on a no-op popup close.
        //  2. A user with TWO accounts on one platform (one healthy, one
        //     flagged dead): reconnecting the healthy one still shares
        //     `connectedPlatform`, so bare platform-match would clear the
        //     OTHER, still-broken account's flag too.
        // `reconnectIdentityConfirmed` (providerAccountIds supplied, so
        // pfmAccounts above is already filtered down to just those PFM
        // account ids) is the only signal that distinguishes "this exact
        // account was just walked through OAuth" from "some account on this
        // platform is still in PFM's list". It comes from the OAuth
        // callback route reading accountIds off PFM's redirect — genuine
        // per-account proof, not a caller-supplied guess. sync-from-pfm
        // (passive AND connect-poll) never has that evidence and so can
        // never clear the flag; the fast-path clear only fires from the
        // callback. Absent that, the flag still self-heals on the next
        // successful publish attempt (lib/posts/needs-reauth.ts) — slower,
        // but never wrong.
        ...(reconnectIdentityConfirmed &&
        connectedPlatform != null &&
        platform === connectedPlatform
          ? { needsReauthAt: null }
          : {}),
      },
    });

    const row: ReconciledRow = {
      id: account.id,
      platform: account.platform,
      username: account.username,
    };
    if (existing) updated.push(row);
    else created.push(row);

    accountsToSync.push(account);
  }

  // Heal disconnects (cross-feature P2-3). The PFM list call above filters
  // `status: "connected"`, so an account disconnected on PFM's side simply
  // isn't in the response — without this, the stale local row stays
  // `disconnectedAt: null` forever and the matcher/worker keep treating it
  // as live. Mark any active POST_FOR_ME row whose providerAccountId is not
  // in the returned connected set as disconnected.
  //
  // BUT NEVER trust an EMPTY list (the "connect defaults to nothing" race): PFM's
  // /social-accounts is briefly eventually-consistent right after a connect, and
  // the list can transiently come back empty (or the request degrade to []). The
  // old `["__none__"]` sentinel turned that into "disconnect EVERY active PFM
  // account", which could wipe the account a user JUST connected. When the list
  // is empty we can't distinguish "all disconnected" from "list not ready yet",
  // so we skip healing this pass — a genuinely-disconnected account is caught on
  // the next non-empty reconcile.
  const connectedProviderIds = allPfmAccounts
    .map((sa) => sa.id)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
  if (connectedProviderIds.length > 0) {
    await prisma.connectedAccount.updateMany({
      where: {
        userId,
        provider: "POST_FOR_ME",
        disconnectedAt: null,
        providerAccountId: { notIn: connectedProviderIds },
      },
      data: { disconnectedAt: new Date() },
    });
  }

  // Sync every account's feed, THEN enqueue the match job — in a single
  // `after()` with sequential awaits (cross-feature P1-5). Previously each
  // sync and the match enqueue were separate `after()` callbacks, which are
  // unordered: the matcher could run against PlatformPost rows the feed sync
  // hadn't written yet, so a freshly connected 2nd platform wasn't grouped
  // on the first pass.
  if (accountsToSync.length > 0) {
    after(async () => {
      await Promise.allSettled(
        accountsToSync.map(async (account) => {
          try {
            // Initial-sync guarantee: an account with ZERO synced posts always
            // gets a sync attempt, throttle or not. The PFM webhook fires
            // seconds after connect — often BEFORE PFM has ingested the
            // account's feed — and its (empty) sync used to consume the only
            // throttle slot, starving the connect-callback + post-connect
            // reconciles for 30 minutes. For platforms with no other refresh
            // surface that froze the account at "0 posts" indefinitely.
            const hasHistory = await prisma.platformPost.findFirst({
              where: { connectedAccountId: account.id },
              select: { id: true },
            });
            if (hasHistory) {
              // Spend guardrail: reconcile runs on EVERY /accounts + campaign
              // page mount and used to force-drain every account's full PFM
              // feed (up to ~40 paid GETs each) every time — cost scaled with
              // page views. Throttle each account to at most one full sync per
              // 30 min (fails open if Redis is down) and drop `force` so the
              // sync uses the incremental path.
              const throttle = await checkRateLimit(
                `pfm-feed-sync:${account.id}`,
                { maxRequests: 1, windowSec: 30 * 60 },
              );
              if (!throttle.allowed) return;
            }
            await postForMeProvider.syncPosts(account, {});
            // Audience metric: refresh followersCount on the same
            // connect/reconcile trigger. PFM exposes no follower field on
            // its social-account API (verified 2026-06-10), so this routes
            // to the per-platform scraper fallbacks at the "bulk" tier —
            // page-mount reconciles are deferrable, and the 30-min throttle
            // above already bounds per-account spend. Never throws; a
            // failed fetch keeps the last-known-good value.
            await syncFollowerCount(account, { tier: "bulk" });
          } catch (err) {
            console.error(
              `[pfm-reconcile] feed sync failed for ${account.id}:`,
              err instanceof Error ? err.message : String(err),
            );
          }
        }),
      );
      try {
        await matchQueue.add(
          "match-after-oauth",
          { userId },
          { jobId: matchJobId(userId) },
        );
      } catch (err) {
        console.error(
          "[pfm-reconcile] match enqueue failed:",
          err instanceof Error ? err.message : String(err),
        );
      }
    });
  }

  return {
    created,
    updated,
    pfmCount: allPfmAccounts.length,
    requestedPlatformPresent,
  };
}
