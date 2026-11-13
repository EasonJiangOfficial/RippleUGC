/**
 * POST /api/community/refresh
 *
 * Community-side manual refresh: re-syncs videos + view metrics for EVERY
 * member's connected and eligible tracking-only accounts using the
 * organization refresh window, so the leader's dashboard reflects the latest
 * platform numbers instead of the last cached sync. Mirrors
 * `POST /api/brand/refresh`, but scoped the COMMUNITY way — ALL of each member's
 * accounts across ALL their brands/campaigns (the "layer above brands" model),
 * NOT pinned to a single campaign.brandId.
 *
 * Before this route the community "Refresh" button only re-fetched the cached
 * aggregation (no platform sync), so members' views never actually updated.
 *
 * Rate-limited to MAX_COMMUNITY_REFRESHES per UTC day, claimed atomically on the
 * community (org-owner) user row so the whole leader team shares one pool.
 * Admins bypass. Guarded by `requireCommunityLeader()`.
 *
 * GET returns the current refresh status only (no sync).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireCommunityLeader } from "@/lib/community/auth";
import { prisma } from "@/lib/prisma";
import { isSameUtcDay } from "@/lib/date-utc";
import { claimDailyRefresh, flooredRemaining } from "@/lib/refresh-cap";
import { awaitMatchJobs } from "@/lib/matching/after-refresh";
import { syncBrandRoster } from "@/lib/brand-roster-sync";
import { getCommunityMemberIds } from "../dashboard/aggregate";
import { routeHandler } from "@/lib/api/json-boundary";

// A community refresh fans out across every member account (token refresh +
// post/view sync + follower sync per account) — give the function room.
export const maxDuration = 300;

/** Fixed daily cap for the community-side manual refresh (mirrors brand). */
const MAX_COMMUNITY_REFRESHES = 5;

async function getStatus(
  user: {
    adminRole: string;
    dashboardRefreshCount: number;
    dashboardRefreshDate: Date | null;
  },
  now: Date = new Date(),
) {
  const isAdmin = user.adminRole === "ADMIN";
  const maxRefreshes = isAdmin ? Number.POSITIVE_INFINITY : MAX_COMMUNITY_REFRESHES;
  const isToday =
    user.dashboardRefreshDate !== null &&
    isSameUtcDay(user.dashboardRefreshDate, now);
  const usedToday = isToday ? user.dashboardRefreshCount : 0;
  return { isAdmin, maxRefreshes, usedToday };
}

async function postHandler(_req: NextRequest) {
  const startedAt = Date.now();
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;
  const communityId = leader.communityId;

  const owner = await prisma.user.findUnique({
    where: { id: communityId },
    select: {
      adminRole: true,
      dashboardRefreshCount: true,
      dashboardRefreshDate: true,
    },
  });
  if (!owner) {
    return NextResponse.json({ error: "Community not found" }, { status: 404 });
  }

  const now = new Date();
  const { isAdmin, maxRefreshes, usedToday } = await getStatus(owner, now);

  if (!isAdmin && usedToday >= maxRefreshes) {
    return NextResponse.json(
      {
        error: `Daily refresh limit reached (${maxRefreshes}/${maxRefreshes}). Try again tomorrow.`,
        refreshesUsed: usedToday,
        refreshesRemaining: 0,
        maxRefreshes,
      },
      { status: 429 },
    );
  }

  // Resolve EVERY member's connected accounts — no campaign.brandId pin (the
  // community lens spans all of a member's brands).
  const memberIds = await getCommunityMemberIds(communityId);
  const accounts =
    memberIds.length === 0
      ? []
      : await prisma.connectedAccount.findMany({
          where: { userId: { in: memberIds }, disconnectedAt: null },
        });

  // Nothing to sync → return status WITHOUT consuming a daily slot.
  if (accounts.length === 0) {
    return NextResponse.json({
      matched: true,
      synced: 0,
      accountsSynced: 0,
      creatorsAffected: 0,
      refreshesUsed: usedToday,
      refreshesRemaining: flooredRemaining(maxRefreshes, usedToday),
      maxRefreshes,
      isAdmin,
      syncErrors: [],
    });
  }

  // Atomically claim the slot BEFORE the expensive sync (mirrors brand refresh).
  const { claimed, count: claimCount } = await claimDailyRefresh(
    prisma.user,
    communityId,
    { plan: "BRAND", isAdmin },
    maxRefreshes,
    now,
  );
  if (!claimed) {
    return NextResponse.json(
      {
        error: `Daily refresh limit reached (${maxRefreshes}/${maxRefreshes}). Try again tomorrow.`,
        refreshesUsed: maxRefreshes,
        refreshesRemaining: 0,
        maxRefreshes,
      },
      { status: 429 },
    );
  }

  // Reuse the shared roster sweep (per-account token refresh + post/view +
  // follower sync, then per-creator cross-platform link + match). Passing the
  // resolved member accounts means resolveBrandRosterAccounts is skipped, so the
  // campaign.brandId scope never applies — `communityId` is used only for logs.
  const { synced, accountsSynced, creatorsAffected, syncErrors, matchJobIds } =
    await syncBrandRoster(communityId, {
      accounts,
      manual: true,
      orgRefreshAt: now,
      includeTrackingOnly: true,
    });

  const matchResult = await awaitMatchJobs(matchJobIds, { timeoutMs: 45_000, deadline: startedAt + 270_000 });
  // An enqueue failure must not turn an incomplete roster match into success.
  const visitedCreators = new Set(accounts.slice(0, accountsSynced).map((account) => account.userId)).size;
  const matched = matchResult.completed === visitedCreators && matchResult.pending === 0 && matchResult.failed === 0;
  const newUsed = claimCount ?? usedToday + 1;

  return NextResponse.json({
    matched,
    synced,
    accountsSynced,
    creatorsAffected,
    refreshesUsed: newUsed,
    refreshesRemaining: flooredRemaining(maxRefreshes, newUsed),
    maxRefreshes,
    isAdmin,
    syncErrors,
  });
}

export const POST = routeHandler("community/refresh POST", postHandler);

export async function GET(_req: NextRequest) {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;

  const owner = await prisma.user.findUnique({
    where: { id: leader.communityId },
    select: {
      adminRole: true,
      dashboardRefreshCount: true,
      dashboardRefreshDate: true,
    },
  });
  if (!owner) {
    return NextResponse.json({ error: "Community not found" }, { status: 404 });
  }

  const { isAdmin, maxRefreshes, usedToday } = await getStatus(owner);
  return NextResponse.json({
    refreshesUsed: usedToday,
    refreshesRemaining: flooredRemaining(maxRefreshes, usedToday),
    maxRefreshes,
    isAdmin,
  });
}
