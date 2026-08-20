/**
 * GET /api/accounts — list all connected social accounts for the user
 * Optional query param: ?campaignId=xxx to filter by campaign
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { resolveActingUserId } from "@/lib/community";
import { connectedAccountScopeWhere } from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";
import { addHours, differenceInDays, isBefore } from "date-fns";
import {
  accountNeedsProviderReconnect,
  isProviderCutoverActive,
} from "@/lib/accounts/provider-cutover";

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
      platform: true,
      username: true,
      platformUserId: true,
      // provider is needed so we can skip the tokenExpiresAt-based
      // tokenExpired computation for POST_FOR_ME accounts (PFM auto-refreshes
      // underlying tokens, so OUR tokenExpiresAt is meaningless for those
      // rows) and use needsReauthAt instead (health-sweep #40).
      provider: true,
      tokenExpiresAt: true,
      // Health-sweep #40: PFM's transparent refresh covers routine token
      // refresh but NOT a dead refresh token / revoked permission /
      // invalidated session — the worker publish path stamps this when it
      // classifies one of those (lib/posts/needs-reauth.ts).
      needsReauthAt: true,
      cookieLinkedAt: true,
      cookieExpiresAt: true,
      autoWarmup: true,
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
      // POST_FOR_ME accounts don't get mediaCount from upstream — fall
      // back to counting synced PlatformPost rows. Single aggregated
      // query, no N+1.
      _count: { select: { platformPosts: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  // Read the env ONCE for the whole list rather than per row.
  const cutoverActive = isProviderCutoverActive();

  return NextResponse.json(
    accounts.map((a) => {
      // Strip the encrypted proxyUrl and the raw needsReauthAt timestamp
      // before sending to client — needsReauthAt only drives the computed
      // tokenExpired boolean below; the response contract doesn't otherwise
      // expose it.
      const { proxyUrl, profileSyncedAt, needsReauthAt, _count, ...rest } = a;
      return {
        ...rest,
        // Fall back to synced PlatformPost count when upstream mediaCount
        // is absent (POST_FOR_ME accounts).
        mediaCount: a.mediaCount ?? _count.platformPosts,
        // POST_FOR_ME accounts: PFM handles routine refresh transparently —
        // our tokenExpiresAt is null and meaningless, so tokenExpired instead
        // reflects needsReauthAt, stamped by the worker publish path when it
        // classifies a HARD provider-credential failure PFM's refresh can't
        // recover from (dead refresh token, revoked permission, invalidated
        // session — health-sweep #40). Direct accounts: TikTok access tokens
        // expire every 24h, so we give a 24h grace window past expiry (one
        // refresh cycle).
        tokenExpired:
          a.provider === "POST_FOR_ME"
            ? needsReauthAt != null
            : a.tokenExpiresAt
              ? a.platform.toUpperCase() === "TIKTOK"
                ? isBefore(addHours(a.tokenExpiresAt, 24), new Date())
                : isBefore(a.tokenExpiresAt, new Date())
              : false,
        tokenExpiresInDays:
          a.provider === "POST_FOR_ME"
            ? null
            : a.tokenExpiresAt
              ? differenceInDays(a.tokenExpiresAt, new Date())
              : null,
        // Post for Me -> Outstand cutover: this row is stored against the
        // OLD provider while new connections go elsewhere, so it cannot
        // publish until its owner reconnects it. Per-account, not global —
        // see lib/accounts/provider-cutover.ts. Always false before the
        // cutover.
        needsProviderReconnect: accountNeedsProviderReconnect(
          a.provider,
          cutoverActive,
        ),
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
