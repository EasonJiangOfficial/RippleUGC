/**
 * POST /api/brand/refresh
 *
 * Brand-side manual refresh: re-syncs videos + view metrics for EVERY creator
 * in the brand's UGC program for posts from the last 14 days, then triggers
 * cross-platform thumbnail matching
 * so the brand dashboard (videos / views / leaderboard) reflects the latest
 * platform numbers instead of the last cached sync.
 *
 * Scope: only the creators' connected accounts attached to THIS brand's
 * campaign (`connectedAccount.campaign.brandId === brandId`) are synced — the
 * exact post set the brand dashboard aggregates (see lib/brand-view-stats). A
 * creator's accounts on another brand's campaign are never touched on this
 * brand's refresh.
 *
 * Rate-limited to MAX_BRAND_REFRESHES per UTC day, claimed atomically on the
 * brand (org-owner) user row so the cap is shared across the brand's whole team
 * — a manager and the owner draw from one daily pool. Admins bypass.
 *
 * Returns: { synced, accountsSynced, creatorsAffected, refreshesUsed,
 *            refreshesRemaining, maxRefreshes, isAdmin, syncErrors }
 *
 * GET /api/brand/refresh
 * Returns current refresh status only (no sync).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { isSameUtcDay } from "@/lib/date-utc";
import { claimDailyRefresh, flooredRemaining } from "@/lib/refresh-cap";
import { syncBrandRoster } from "@/lib/brand-roster-sync";
import { routeHandler } from "@/lib/api/json-boundary";
import { orgViewRefreshCutoff } from "@/lib/sync/org-view-refresh";

// A brand refresh can fan out across MANY creator accounts (token refresh +
// post sync + follower sync per account). Give the serverless function room
// to finish the sequential sweep without being killed mid-sync.
export const maxDuration = 300;

/** Fixed daily cap for the brand-side manual refresh (owner-requested). */
const MAX_BRAND_REFRESHES = 5;

/** Resolve the brand's daily-refresh cap + usage from the org-owner user row. */
async function getBrandRefreshStatus(
  user: {
    adminRole: string;
    dashboardRefreshCount: number;
    dashboardRefreshDate: Date | null;
  },
  now: Date = new Date(),
) {
  const isAdmin = user.adminRole === "ADMIN";
  const maxRefreshes = isAdmin ? Number.POSITIVE_INFINITY : MAX_BRAND_REFRESHES;
  const isToday =
    user.dashboardRefreshDate !== null &&
    isSameUtcDay(user.dashboardRefreshDate, now);
  const usedToday = isToday ? user.dashboardRefreshCount : 0;
  return { isAdmin, maxRefreshes, usedToday };
}

async function postHandler(_req: NextRequest) {
  // Owner OR manager of the brand may trigger a refresh. The cap is claimed
  // on `brandId` (the org-owner user), so the whole team shares one pool.
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;
  const brandId = brand.brandId;

  const owner = await prisma.user.findUnique({
    where: { id: brandId },
    select: {
      adminRole: true,
      dashboardRefreshCount: true,
      dashboardRefreshDate: true,
    },
  });
  if (!owner) {
    return NextResponse.json({ error: "Brand not found" }, { status: 404 });
  }

  // Capture `now` ONCE — drives both the UTC-day usage check and the atomic
  // claim's row stamp so a request crossing 00:00 UTC can't straddle buckets.
  const now = new Date();
  const { isAdmin, maxRefreshes, usedToday } = await getBrandRefreshStatus(
    owner,
    now,
  );

  // Cheap pre-check so an over-cap caller 429s without scanning the roster.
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

  // Resolve the brand roster → the creators' accounts ON this brand's campaign.
  const memberships = await prisma.brandMembership.findMany({
    where: { brandId },
    select: { creatorId: true },
  });
  const creatorIds = memberships.map((m) => m.creatorId);

  const accounts =
    creatorIds.length === 0
      ? []
      : await prisma.connectedAccount.findMany({
          where: {
            userId: { in: creatorIds },
            disconnectedAt: null,
            // Brand scope: only accounts posting for THIS brand's campaign —
            // the same set lib/brand-view-stats aggregates with scopeBrandId.
            campaign: { brandId },
          },
        });

  // Nothing to sync → return the current status WITHOUT consuming a daily slot
  // (don't burn the brand's quota on an empty roster).
  if (accounts.length === 0) {
    return NextResponse.json({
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

  // Atomically claim the slot BEFORE the expensive sync loop, so parallel
  // requests can't all run the full sync and over-count (mirrors the
  // creator-side campaign refresh).
  const { claimed, count: claimCount } = await claimDailyRefresh(
    prisma.user,
    brandId,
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

  // Slot claimed — run the shared roster sync (token refresh + post/view sync
  // + follower sync per account, then cross-platform link + match for affected
  // creators). The same sweep the payday auto-refresh cron runs.
  const { synced, accountsSynced, creatorsAffected, syncErrors } =
    await syncBrandRoster(brandId, {
      accounts,
      manual: true,
      postedSince: orgViewRefreshCutoff(now),
    });

  // Counter was already atomically incremented in the claim — use its
  // authoritative post-claim count (falls back to the optimistic estimate).
  const newUsed = claimCount ?? usedToday + 1;

  return NextResponse.json({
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

export const POST = routeHandler("brand/refresh POST", postHandler);

export async function GET(_req: NextRequest) {
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;

  const owner = await prisma.user.findUnique({
    where: { id: brand.brandId },
    select: {
      adminRole: true,
      dashboardRefreshCount: true,
      dashboardRefreshDate: true,
    },
  });
  if (!owner) {
    return NextResponse.json({ error: "Brand not found" }, { status: 404 });
  }

  const { isAdmin, maxRefreshes, usedToday } = await getBrandRefreshStatus(owner);

  return NextResponse.json({
    refreshesUsed: usedToday,
    refreshesRemaining: flooredRemaining(maxRefreshes, usedToday),
    maxRefreshes,
    isAdmin,
  });
}
