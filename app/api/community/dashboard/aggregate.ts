/**
 * Cross-brand member aggregation — the "layer above brands" core query helpers
 * shared by the community leader API routes (dashboard, creators, leaderboard).
 *
 * Community is a LAYER ABOVE BRANDS: every rollup groups by member `userId`
 * across ALL their campaigns/brands, NEVER a single `campaignId`. This is the
 * fix for KNOWN BUG A (the brand dashboard only counts the brand's own
 * `campaignId`, so members' own-campaign posts roll up to 0).
 *
 * Mirrors the aggregation style of `app/api/brand/dashboard/route.ts` but keyed
 * on `ScheduledPost.userId` instead of `campaignId`. Views come from the
 * synced `PlatformPost.viewCount` row linked from each published target;
 * missing platform posts coalesce to 0.
 *
 * Money MUST NEVER reach the member-facing path. Earnings live in a separate
 * helper (`aggregateMemberEarnings`) the leader-only routes layer on top of the
 * money-free {@link CommunityMemberRow}. See docs/plans/community-feature.md.
 */
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";
import { resolveDisplayImage } from "@/lib/resolve-image";
import type {
  CommunityMemberRow,
  CommunityLeaderboardEntry,
  LeaderboardWindow,
} from "@/lib/community/types";

/**
 * Resolve a leaderboard window to a UTC lower bound, or `null` for "all".
 * "7d"/"30d" are inclusive of the trailing N days (today included).
 */
export function windowStart(window: LeaderboardWindow): Date | null {
  if (window === "all") return null;
  const days = window === "7d" ? 7 : 30;
  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);
  start.setUTCDate(start.getUTCDate() - (days - 1));
  return start;
}

/**
 * All creator userIds who are members of this community. A member is any
 * creator with a `BrandMembership(brandId = communityId)` — automatic, no
 * per-creator consent.
 */
export async function getCommunityMemberIds(
  communityId: string,
): Promise<string[]> {
  const memberships = await prisma.brandMembership.findMany({
    where: { brandId: communityId },
    select: { creatorId: true },
  });
  return memberships.map((m) => m.creatorId);
}

interface MemberAccumulator {
  videoCount: number;
  totalViews: number;
}

/**
 * Aggregate each member's PUBLISHED activity across ALL their campaigns/brands.
 *
 * - Groups by `ScheduledPost.userId` (NOT campaignId) — the BUG A fix.
 * - Sums `PostTarget.viewCount` (null → 0).
 * - When `window` is provided, only targets whose `publishedAt` falls inside the
 *   window contribute views/videos (mirrors the brand dashboard's
 *   `publishedTargetsForSeries` windowing). "all" applies no time filter.
 * - "Brands they're working with" = distinct brand names across each member's
 *   `Campaign` rows where `brandId != null`.
 *
 * Returns one money-free {@link CommunityMemberRow} per member id, including
 * members with zero activity (so freshly joined creators still appear).
 */
export async function aggregateMembers(
  memberIds: string[],
  window: LeaderboardWindow = "all",
): Promise<CommunityMemberRow[]> {
  if (memberIds.length === 0) return [];

  const start = windowStart(window);

  // Pull member identities, their published posts (with windowed targets), and
  // the brands across all their campaigns — all keyed on member userId.
  const [members, posts, campaigns] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: memberIds } },
      select: { id: true, name: true, image: true },
    }),
    prisma.scheduledPost.findMany({
      where: {
        userId: { in: memberIds },
        status: "PUBLISHED",
      },
      select: {
        userId: true,
        targets: {
          // Window filters on the target's own publishedAt so a post only
          // counts in the window where its platform targets actually published.
          where: {
            status: "PUBLISHED",
            ...(start ? { publishedAt: { gte: start, not: null } } : {}),
          },
          select: { platformPost: { select: { viewCount: true } } },
        },
      },
    }),
    prisma.campaign.findMany({
      where: {
        userId: { in: memberIds },
        brandId: { not: null },
      },
      select: {
        userId: true,
        brand: { select: { brandName: true, name: true } },
      },
    }),
  ]);

  // Video + view rollup per member. When windowed, a post with no in-window
  // targets contributes 0 videos (it didn't publish in the window).
  const statsByMember = new Map<string, MemberAccumulator>();
  for (const post of posts) {
    if (start && post.targets.length === 0) continue;
    const acc = statsByMember.get(post.userId) ?? {
      videoCount: 0,
      totalViews: 0,
    };
    const postViews = post.targets.reduce(
      (sum, t) => sum + (t.platformPost?.viewCount ?? 0),
      0,
    );
    statsByMember.set(post.userId, {
      videoCount: acc.videoCount + 1,
      totalViews: acc.totalViews + postViews,
    });
  }

  // Distinct brand names per member across all their campaigns.
  const brandsByMember = new Map<string, Set<string>>();
  for (const c of campaigns) {
    const label = c.brand?.brandName ?? c.brand?.name;
    if (!label) continue;
    const set = brandsByMember.get(c.userId) ?? new Set<string>();
    set.add(label);
    brandsByMember.set(c.userId, set);
  }

  const resolvedImages = await Promise.all(
    members.map((m) => resolveDisplayImage(m.image)),
  );

  return members.map((m, i) => {
    const stats = statsByMember.get(m.id);
    const brands = Array.from(brandsByMember.get(m.id) ?? []).sort();
    return {
      creatorId: m.id,
      name: m.name,
      image: resolvedImages[i],
      totalViews: stats?.totalViews ?? 0,
      videoCount: stats?.videoCount ?? 0,
      brandCount: brands.length,
      brands,
    };
  });
}

/**
 * Per-member read-only earnings METRICS for the LEADER path only. Sums
 * `Payment.amount` (SENT/CONFIRMED) across every campaign the member earned on
 * within this community's brands is NOT the model — community is a layer above
 * brands, so we sum the member's confirmed earnings across ALL their brands
 * (decision 5: leaders see per-creator + aggregate earnings metrics).
 *
 * Decimal money column (audit P1-8) — accumulate with Decimal arithmetic,
 * serialize once with `toNum`. NEVER call this on the member-facing path.
 */
export async function aggregateMemberEarnings(
  memberIds: string[],
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (memberIds.length === 0) return result;

  const grouped = await prisma.payment.groupBy({
    by: ["creatorId"],
    _sum: { amount: true },
    where: {
      creatorId: { in: memberIds },
      status: { in: ["SENT", "CONFIRMED"] },
    },
  });

  for (const row of grouped) {
    result.set(row.creatorId, toNum(row._sum.amount));
  }
  return result;
}

/**
 * Rank money-free member rows by total views (desc), assigning 1-based ranks.
 * Ties break on videoCount (desc) then name for a stable order.
 */
export function rankLeaderboard(
  rows: ReadonlyArray<CommunityMemberRow>,
): CommunityLeaderboardEntry[] {
  return [...rows]
    .sort((a, b) => {
      if (b.totalViews !== a.totalViews) return b.totalViews - a.totalViews;
      if (b.videoCount !== a.videoCount) return b.videoCount - a.videoCount;
      return (a.name ?? "").localeCompare(b.name ?? "");
    })
    .map((row, i) => ({
      rank: i + 1,
      creatorId: row.creatorId,
      name: row.name,
      image: row.image,
      totalViews: row.totalViews,
      videoCount: row.videoCount,
    }));
}

/**
 * Daily views/videos time-series across ALL members' campaigns for the last
 * `days` days (default 90), seeded with zero-days for a continuous x-axis.
 * Mirrors the brand dashboard's series shape but cross-campaign. Money-free.
 */
export interface CommunityTimeSeriesPoint {
  date: string; // YYYY-MM-DD (UTC)
  views: number;
  videos: number;
}

function toDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export async function aggregateTimeSeries(
  memberIds: string[],
  days = 90,
): Promise<CommunityTimeSeriesPoint[]> {
  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);
  start.setUTCDate(start.getUTCDate() - (days - 1));

  const seriesMap = new Map<string, CommunityTimeSeriesPoint>();
  const now = new Date();
  const cursor = new Date(start);
  while (cursor <= now) {
    const key = toDateKey(cursor);
    seriesMap.set(key, { date: key, views: 0, videos: 0 });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  if (memberIds.length === 0) {
    return Array.from(seriesMap.values());
  }

  const [postsForSeries, targetsForSeries] = await Promise.all([
    // One row per video published in the window (keyed on updatedAt, matching
    // the brand dashboard's publish-time proxy).
    prisma.scheduledPost.findMany({
      where: {
        userId: { in: memberIds },
        status: "PUBLISHED",
        updatedAt: { gte: start },
      },
      select: { updatedAt: true },
    }),
    // Views bucketed by the platform target's publishedAt.
    prisma.postTarget.findMany({
      where: {
        scheduledPost: {
          userId: { in: memberIds },
          status: "PUBLISHED",
        },
        status: "PUBLISHED",
        publishedAt: { gte: start, not: null },
      },
      select: {
        publishedAt: true,
        platformPost: { select: { viewCount: true } },
      },
    }),
  ]);

  for (const p of postsForSeries) {
    const point = seriesMap.get(toDateKey(p.updatedAt));
    if (point) point.videos += 1;
  }
  for (const t of targetsForSeries) {
    if (!t.publishedAt) continue;
    const point = seriesMap.get(toDateKey(t.publishedAt));
    if (point) point.views += t.platformPost?.viewCount ?? 0;
  }

  return Array.from(seriesMap.values());
}
