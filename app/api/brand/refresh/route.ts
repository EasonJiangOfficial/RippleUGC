/**
 * POST /api/brand/refresh
 *
 * Brand-side manual refresh: re-syncs videos + view metrics for EVERY creator
 * in the brand's UGC program, then triggers cross-platform thumbnail matching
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
import { getSiteSettings } from "@/lib/site-settings";
import { syncPostsForAccount } from "@/lib/providers";
import { ensureFreshAccountToken } from "@/lib/token-refresh";
import { syncFollowerCount } from "@/lib/sync/follower-sync";
import { linkFromScheduledPosts } from "@/lib/matching/link-scheduled";
import { matchQueue } from "@/lib/queue";
import { isSameUtcDay } from "@/lib/date-utc";
import { claimDailyRefresh, flooredRemaining } from "@/lib/refresh-cap";

// A brand refresh can fan out across MANY creator accounts (token refresh +
// post sync + follower sync per account). Give the serverless function room
// to finish the sequential sweep without being killed mid-sync.
export const maxDuration = 300;

/** Fixed daily cap for the brand-side manual refresh (owner-requested). */
const MAX_BRAND_REFRESHES = 5;

/**
 * Hard ceiling on accounts synced in one refresh — a backstop so a brand with
 * an unusually large roster can't run the function past its budget. Exceeding
 * it is logged (never silently truncated); realistic brands stay well under.
 */
const MAX_ACCOUNTS_PER_REFRESH = 200;

/** Human label for sync error messages, covering every platform. */
function platformLabel(platform: string): string {
  if (platform === "INSTAGRAM") return "Instagram";
  if (platform === "TIKTOK") return "TikTok";
  if (platform === "YOUTUBE") return "YouTube";
  if (platform === "FACEBOOK") return "Facebook";
  return platform;
}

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

export async function POST(_req: NextRequest) {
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

  const settings = await getSiteSettings();

  // Cap the fan-out as a runtime backstop — never silently truncate.
  const toSync = accounts.slice(0, MAX_ACCOUNTS_PER_REFRESH);
  if (accounts.length > MAX_ACCOUNTS_PER_REFRESH) {
    console.warn(
      `[Brand Refresh] brand ${brandId}: ${accounts.length} accounts exceed the ${MAX_ACCOUNTS_PER_REFRESH}/refresh cap — syncing the first ${MAX_ACCOUNTS_PER_REFRESH}.`,
    );
  }

  let totalSynced = 0;
  const syncErrors: string[] = [];
  // Creators with ≥1 newly-synced post — only these need link + match work.
  const affectedCreators = new Set<string>();

  for (const account of toSync) {
    const label = `${platformLabel(account.platform)} @${account.username}`;

    // POST_FOR_ME accounts auto-refresh through PFM (tokenExpiresAt null);
    // direct-provider tokens are refreshed when stale.
    let freshAccount = account;
    try {
      freshAccount = await ensureFreshAccountToken(account);
    } catch {
      syncErrors.push(`${label}: token expired, creator must reconnect`);
      continue;
    }

    try {
      const result = await syncPostsForAccount(freshAccount, {
        viewFreezeDays: settings.viewFreezeDays,
      });
      totalSynced += result.synced;
      if (result.synced > 0) affectedCreators.add(account.userId);
      if (result.errors > 0) {
        syncErrors.push(`${label}: ${result.errors} sync errors`);
      }
      // Audience metric rides the same user-triggered refresh (interactive
      // budget tier). Never throws; a failed fetch keeps last-known-good.
      await syncFollowerCount(freshAccount, { tier: "interactive" });
    } catch (err: unknown) {
      const isAxiosLike = (
        e: unknown,
      ): e is { response?: { data?: { error?: { message?: string } } } } =>
        typeof e === "object" && e !== null && "response" in e;
      const msg = isAxiosLike(err)
        ? err.response?.data?.error?.message ??
          (err instanceof Error ? err.message : "Unknown error")
        : err instanceof Error
          ? err.message
          : "Unknown error";
      syncErrors.push(`${label}: ${msg}`);
      console.error(
        `[Brand Refresh] Error syncing account ${account.id} (${label}):`,
        err,
      );
    }
  }

  // Per affected creator: link known same-video scheduled pairs, then enqueue
  // hash/caption matching (deduped by jobId) so cross-platform copies group
  // into one UnifiedVideo and the dashboard stops double-counting them.
  for (const creatorId of affectedCreators) {
    try {
      await linkFromScheduledPosts(creatorId);
    } catch (err) {
      console.error(
        `[Brand Refresh] Scheduled-post linking failed for ${creatorId}:`,
        err,
      );
    }
    try {
      await matchQueue.add(
        "match-after-brand-refresh",
        { userId: creatorId },
        { jobId: `match-user-${creatorId}` },
      );
    } catch (err) {
      console.error(
        `[Brand Refresh] match enqueue failed for ${creatorId}:`,
        err,
      );
    }
  }

  // Counter was already atomically incremented in the claim — use its
  // authoritative post-claim count (falls back to the optimistic estimate).
  const newUsed = claimCount ?? usedToday + 1;

  return NextResponse.json({
    synced: totalSynced,
    accountsSynced: toSync.length,
    creatorsAffected: affectedCreators.size,
    refreshesUsed: newUsed,
    refreshesRemaining: flooredRemaining(maxRefreshes, newUsed),
    maxRefreshes,
    isAdmin,
    syncErrors,
  });
}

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
