/**
 * GET /api/accounts — list all connected social accounts for the user
 * Optional query param: ?campaignId=xxx to filter by campaign
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { resolveActingUserId } from "@/lib/community";
import { connectedAccountScopeWhere } from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";
import { differenceInDays, isBefore } from "date-fns";
import { isAccountTokenExpired } from "@/lib/accounts/token-expired";
import { groupLiveAccountCards } from "@/lib/accounts/collapse-live-cards";
import { needsTikTokBusinessReconnect } from "@/lib/providers/pfm-tiktok-business";
import { youtubeDirectRolloutMode } from "@/lib/providers/youtube-rollout";
import { youtubeDirectPromptAccountIds } from "@/lib/accounts/youtube-direct-prompt";
import { countSyncedPosts } from "@/lib/connected-account/synced-post-counts";
import {
  isPublicHandleAccount,
  isTrackingOnlyAccount,
} from "@/lib/connected-account/rails";

export async function GET(req: NextRequest) {
  const { userId: sessionUserId, error } = await requireSession();
  if (error) return error;

  const acting = await resolveActingUserId(sessionUserId!);
  if (acting.error) return acting.error;
  const userId = acting.actingUserId;

  const { searchParams } = new URL(req.url);
  const campaignId = searchParams.get("campaignId");

  const impersonationWhere = acting.impersonating
    ? await connectedAccountScopeWhere(acting.scopeOrgId!, userId!)
    : {};

  const accounts = await prisma.connectedAccount.findMany({
    where: {
      userId: userId!,
      disconnectedAt: null,
      ...(campaignId ? { campaignId } : {}),
      ...impersonationWhere,
    },
    select: {
      id: true,
      // Required by LiveAccountCard. This route is already hard-scoped to one
      // `userId` in the where clause, so it can never merge two creators — but
      // the field is mandatory precisely so a multi-user caller cannot omit
      // it. Stripped from the response below; it is not part of the contract.
      userId: true,
      platform: true,
      username: true,
      platformUserId: true,
      // provider is needed so we can skip the tokenExpiresAt-based
      // tokenExpired computation for POST_FOR_ME accounts (PFM auto-refreshes
      // underlying tokens, so OUR tokenExpiresAt is meaningless for those
      // rows) and use needsReauthAt instead (health-sweep #40).
      provider: true,
      // Which PFM connection type this account holds. Drives the
      // needsTikTokBusinessReconnect flag below — see
      // lib/providers/pfm-tiktok-business.ts.
      providerPlatformSlug: true,
      tokenExpiresAt: true,
      // Health-sweep #40: PFM's transparent refresh covers routine token
      // refresh but NOT a dead refresh token / revoked permission /
      // invalidated session — the worker publish path stamps this when it
      // classifies one of those (lib/posts/needs-reauth.ts).
      needsReauthAt: true,
      cookieLinkedAt: true,
      cookieExpiresAt: true,
      // TOMBSTONE (2026-08-08): `autoWarmup` was selected + returned here for
      // the (already removed) per-account auto-warmup toggle. The column went
      // with the in-app warmup product.
      // proxyUrl is encrypted; we only surface a boolean to the client.
      proxyUrl: true,
      createdAt: true,
      campaignId: true,
      campaign: { select: { id: true, name: true, color: true } },
      // Instagram Business profile data (refreshed periodically)
      displayName: true,
      profilePictureUrl: true,
      followersCount: true,
      followsCount: true,
      mediaCount: true,
      biography: true,
      website: true,
      profileSyncedAt: true,
      // Facebook Page link metadata
      fbPageName: true,
    },
    orderBy: { createdAt: "desc" },
  });

  // Two live rows for the same platform + handle (Outstand + Post for Me)
  // used to render as two cards. The composer selects against the card, so
  // the survivor must be the usable credential — see collapseLiveAccountCards.
  //
  // Grouped, not collapsed: a hidden row keeps its own PlatformPosts, so the
  // post-count roll-up below has to span the whole group. Reading the
  // survivor's count alone under-reported a collapsed card's post total.
  const byId = new Map(accounts.map((a) => [a.id, a]));
  // A tracking-only row and a login row for the same handle are one card, and
  // the card must be the LOGIN row: it is the one that can post, and the one a
  // campaign assignment on this card should move. `groupLiveAccountCards` reads
  // both as "not expired" and breaks the tie on id, so settle it here.
  const groups = groupLiveAccountCards(accounts).map((g) => {
    if (!isPublicHandleAccount(g.card)) return g;
    const login = g.memberIds
      .map((id) => byId.get(id)!)
      .find((m) => !isPublicHandleAccount(m));
    return login
      ? { card: login, memberIds: [login.id, ...g.memberIds.filter((id) => id !== login.id)] }
      : g;
  });

  // The "reconnect YouTube onto Ripple's own limit" prompt. With the rollout
  // off the field is absent and no query runs, so the response is unchanged.
  const ytMode = youtubeDirectRolloutMode();
  // POST_FOR_ME accounts don't get mediaCount from upstream — fall back to
  // counting synced PlatformPost rows, for THESE accounts only (see
  // countSyncedPosts for why this is not a relation `_count`).
  const [ytPromptIds, postCounts] = await Promise.all([
    ytMode === "off" ? null : youtubeDirectPromptAccountIds(accounts, ytMode),
    countSyncedPosts(accounts.map((a) => a.id)),
  ]);

  return NextResponse.json(
    groups.map(({ card: a, memberIds }) => {
      // Strip the encrypted proxyUrl, the raw needsReauthAt timestamp and the
      // owner id before sending to client — needsReauthAt only drives the
      // computed tokenExpired boolean below; the response contract doesn't
      // otherwise expose either.
      const {
        proxyUrl,
        profileSyncedAt,
        needsReauthAt,
        userId: _ownerId,
        ...rest
      } = a;
      const groupPostCount = memberIds.reduce(
        (n, id) => n + (postCounts.get(id) ?? 0),
        0,
      );
      // Display marker for a boosted handle. Safety stays on the token
      // (hasApiRail / FORBIDDEN_SELECT). accessToken is never selected here.
      const partnerManaged = a.provider === "PARTNER";
      return {
        ...rest,
        partnerManaged,
        // Added by username: Ripple reads it, nobody posts from it through
        // Ripple until the student logs in to it. Display only.
        trackingOnly: isTrackingOnlyAccount(a),
        // Fall back to synced PlatformPost count when upstream mediaCount
        // is absent (POST_FOR_ME accounts) — summed over every row the card
        // stands for, not just the survivor.
        mediaCount: a.mediaCount ?? groupPostCount,
        // POST_FOR_ME accounts: PFM handles routine refresh transparently —
        // our tokenExpiresAt is null and meaningless, so tokenExpired instead
        // reflects needsReauthAt, stamped by the worker publish path when it
        // classifies a HARD provider-credential failure PFM's refresh can't
        // recover from (dead refresh token, revoked permission, invalidated
        // session — health-sweep #40). Direct accounts: TikTok access tokens
        // expire every 24h, so we give a 24h grace window past expiry (one
        // refresh cycle).
        tokenExpired: isAccountTokenExpired({ ...a, needsReauthAt }),
        // TRUE only for a TikTok account still on Post for Me's legacy
        // `tiktok` connection. This is NOT a health signal: the credential is
        // fine and nothing about the row is wrong — the shared TikTok app it
        // sits behind has hit its cap, so the account has to be connected
        // again on the Business rail. Never set for Instagram/YouTube/Facebook,
        // never for a direct (TIKTOK_DIRECT) row, never once already migrated.
        needsTikTokBusinessReconnect: needsTikTokBusinessReconnect(a),
        // NOT a health signal either: a Post for Me YouTube channel that can
        // move onto Ripple's own daily upload limit (lib/providers/youtube-rollout.ts).
        ...(ytPromptIds
          ? { needsYouTubeDirectReconnect: ytPromptIds.has(a.id) }
          : {}),
        tokenExpiresInDays:
          partnerManaged || a.provider === "POST_FOR_ME"
            ? null
            : a.tokenExpiresAt
              ? differenceInDays(a.tokenExpiresAt, new Date())
              : null,
        cookieLinked: !!a.cookieLinkedAt,
        cookieExpired: a.cookieExpiresAt
          ? isBefore(a.cookieExpiresAt, new Date())
          : false,
        cookieExpiresInDays: a.cookieExpiresAt
          ? differenceInDays(a.cookieExpiresAt, new Date())
          : null,
        hasProxy: !!proxyUrl,
        profileSyncedAt: profileSyncedAt ? profileSyncedAt.toISOString() : null,
      };
    })
  );
}
