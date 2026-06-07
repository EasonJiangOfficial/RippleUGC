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
  /**
   * The community org's user id. Campaigns whose `brandId` IS the community are
   * excluded from each member's brand set (a community is itself a BRAND-role
   * user, but it is not one of the member's external brand partners). Mirrors
   * the member-facing aggregator (app/api/communities/aggregate.ts). Omit only
   * in tests that don't exercise the community-as-brand case.
   */
  communityId?: string,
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
      },
      select: {
        userId: true,
        name: true,
        brandId: true,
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

  // Distinct brand names + distinct campaign names per member across all their
  // campaigns. Brands only count campaigns attached to a brand (brandId != null);
  // campaign names cover every campaign the member owns (FIX 2).
  const brandsByMember = new Map<string, Set<string>>();
  const campaignsByMember = new Map<string, Set<string>>();
  for (const c of campaigns) {
    // Count campaigns attached to a real external brand, excluding the community
    // org itself (it's a BRAND-role user but not one of the member's partners).
    if (c.brandId && c.brandId !== communityId) {
      const label = c.brand?.brandName ?? c.brand?.name;
      if (label) {
        const set = brandsByMember.get(c.userId) ?? new Set<string>();
        set.add(label);
        brandsByMember.set(c.userId, set);
      }
    }
    if (c.name) {
      const set = campaignsByMember.get(c.userId) ?? new Set<string>();
      set.add(c.name);
      campaignsByMember.set(c.userId, set);
    }
  }

  const resolvedImages = await Promise.all(
    members.map((m) => resolveDisplayImage(m.image)),
  );

  return members.map((m, i) => {
    const stats = statsByMember.get(m.id);
    const brands = Array.from(brandsByMember.get(m.id) ?? []).sort();
    const campaignNames = Array.from(campaignsByMember.get(m.id) ?? []).sort();
    return {
      creatorId: m.id,
      name: m.name,
      image: resolvedImages[i],
      totalViews: stats?.totalViews ?? 0,
      videoCount: stats?.videoCount ?? 0,
      brandCount: brands.length,
      brands,
      campaigns: campaignNames,
      campaignCount: campaignNames.length,
    };
  });
}

/** A single view-bonus tier: at >= `views`, the video earns `bonus`. */
interface ViewBonusTier {
  views: number;
  bonus: number;
}

/** Parse a JSON view-bonus snapshot into a typed tier list (defensive). */
function parseViewBonuses(raw: unknown): ViewBonusTier[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (t): t is { views: number; bonus: number } =>
        !!t &&
        typeof (t as { views?: unknown }).views === "number" &&
        typeof (t as { bonus?: unknown }).bonus === "number",
    )
    .map((t) => ({ views: t.views, bonus: t.bonus }));
}

/**
 * Pay one video earned at its locked-in snapshot rate. Mirrors the creator
 * dashboard's `_applyConfig` (lib/dashboard-earnings.ts) so a leader sees the
 * same earnings a creator sees: base pay (gated by a min-views floor) plus the
 * highest matching view-bonus tier (ADD = stack on base, otherwise MAX).
 */
function payForVideo(
  views: number,
  paymentPerVideo: number,
  basePayMinViews: number,
  viewBonuses: ViewBonusTier[],
  viewBonusMode: string,
): number {
  const basePay =
    basePayMinViews > 0 && views < basePayMinViews ? 0 : paymentPerVideo;
  let bonus = 0;
  if (views > 0 && viewBonuses.length > 0) {
    const sorted = [...viewBonuses].sort((a, b) => a.views - b.views);
    for (const tier of sorted) if (views >= tier.views) bonus = tier.bonus;
  }
  return bonus > 0
    ? viewBonusMode === "ADD"
      ? basePay + bonus
      : Math.max(basePay, bonus)
    : basePay;
}

/**
 * Per-member read-only **accrued** earnings METRICS for the LEADER path only.
 *
 * This is what each creator has EARNED from their content — views × the pay
 * rate locked onto each post at publish time — mirroring the creator's own
 * dashboard/finances. It is NOT confirmed payouts (`Payment` SENT/CONFIRMED),
 * which are typically $0 because no money has been sent through Ripple yet.
 * Sourced from `PlatformPost` pay-rate snapshots across ALL the member's brands
 * (community is a layer above brands). Cross-platform posts (one `UnifiedVideo`)
 * pay ONCE, on the MAX views in the group. NEVER call this on the member-facing
 * path.
 */
export async function aggregateMemberEarnings(
  memberIds: string[],
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (memberIds.length === 0) return result;

  const posts = await prisma.platformPost.findMany({
    where: {
      // Match the hero/trend earnings scope (currently-connected accounts only)
      // so the members table's Earnings column reconciles with the hero total —
      // otherwise a disconnected account's pay would inflate the per-member rows
      // but not the hero KPI.
      connectedAccount: { userId: { in: memberIds }, disconnectedAt: null },
      paymentPerVideoSnapshot: { not: null },
    },
    select: {
      viewCount: true,
      paymentPerVideoSnapshot: true,
      basePayMinViewsSnapshot: true,
      viewBonusesSnapshot: true,
      viewBonusModeSnapshot: true,
      connectedAccount: { select: { userId: true } },
      unifiedVideoLink: { select: { unifiedVideoId: true } },
    },
  });

  interface Vid {
    userId: string;
    views: number;
    pay: number;
  }
  // Dedup cross-platform posts: per member, group by unifiedVideoId and keep the
  // single highest-view post (pay once, on the best-performing platform). Posts
  // with no unified link are standalone videos.
  const bestByGroup = new Map<string, Vid>(); // key: `${userId}::${unifiedVideoId}`
  const standalone: Vid[] = [];

  for (const p of posts) {
    const userId = p.connectedAccount.userId;
    const views = p.viewCount ?? 0;
    const pay = payForVideo(
      views,
      toNum(p.paymentPerVideoSnapshot),
      p.basePayMinViewsSnapshot ?? 0,
      parseViewBonuses(p.viewBonusesSnapshot),
      p.viewBonusModeSnapshot ?? "MAX",
    );
    const uvId = p.unifiedVideoLink?.unifiedVideoId ?? null;
    if (uvId) {
      const key = `${userId}::${uvId}`;
      const prev = bestByGroup.get(key);
      if (!prev || views > prev.views) bestByGroup.set(key, { userId, views, pay });
    } else {
      standalone.push({ userId, views, pay });
    }
  }

  const add = (userId: string, pay: number) =>
    result.set(userId, (result.get(userId) ?? 0) + pay);
  for (const v of bestByGroup.values()) add(v.userId, v.pay);
  for (const v of standalone) add(v.userId, v.pay);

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
