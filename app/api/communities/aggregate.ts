/**
 * Member-facing community aggregation (NO money).
 *
 * Community is a LAYER ABOVE BRANDS: every rollup groups by member `userId`
 * across ALL their campaigns/brands, never a single `campaignId` (this is the
 * fix for KNOWN BUG A — the brand dashboard only counts the brand's own
 * campaignId, so members' own-campaign posts roll up to 0).
 *
 * Money MUST NEVER reach this path — the returned shapes
 * ({@link CommunityMemberRow}, {@link CommunityLeaderboardEntry}) carry no
 * earnings field by design, and no Payment/Decimal read happens here.
 *
 * Views come from the synced `PlatformPost.viewCount` row linked from each
 * published target. Missing platform posts coalesce to 0 so totals never NaN.
 *
 * Scoped to this lane (app/api/communities/*). See docs/plans/community-feature.md.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type {
  CommunityLeaderboardEntry,
  CommunityMemberRow,
  LeaderboardWindow,
} from "@/lib/community";
import { resolveDisplayImage } from "@/lib/resolve-image";

/** Days back for a windowed leaderboard. `all` returns null (no time filter). */
function windowStart(window: LeaderboardWindow): Date | null {
  if (window === "all") return null;
  const days = window === "7d" ? 7 : 30;
  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);
  start.setUTCDate(start.getUTCDate() - (days - 1));
  return start;
}

/**
 * Creator ids of every member of this community (a creator with a
 * BrandMembership to the community org). Access is automatic — no consent.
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

interface MemberSeed {
  creatorId: string;
  name: string | null;
  image: string | null;
}

interface MemberPostStats {
  userId: string;
  videoCount: number;
  totalViews: number;
}

/**
 * Videos published and views earned, PER MEMBER, COMPUTED IN POSTGRES.
 *
 * ⚠️ THIS USED TO LOAD EVERY ROW. It was a `scheduledPost.findMany` with a
 * NESTED `targets` select and no `take` on either level, then summed in
 * JavaScript. 200 members × 500 published posts × their targets is one
 * unbounded result set in one handler — and it degrades as a TIMEOUT, which
 * surfaces to a member as a blank page rather than as any error a human can
 * read. It also got strictly worse with every signup.
 *
 * ═══ WHY IT IS A GROUPED QUERY AND NOT A `take` ════════════════════════════
 * A `take` would have been one line, and it would have been WRONG: the caller
 * renders `totalVideos` / `totalViews` as headline TOTALS for the whole
 * community. Bounding the rows would silently turn those into "the total of the
 * first N", which is a confidently-wrong number — worse than a slow page. The
 * only bound that keeps the totals true is to never load the rows: the result
 * here is ONE ROW PER MEMBER whatever the post count.
 *
 * ═══ IT REPRODUCES THE OLD SEMANTICS EXACTLY ═══════════════════════════════
 * Both details are load-bearing and both were easy to lose:
 *   - the target predicate lives in the ON clause of a LEFT JOIN, not in WHERE,
 *     so an all-time `videoCount` still counts a PUBLISHED post that has no
 *     PUBLISHED target (the old code only skipped those when a window was set);
 *   - `COUNT(DISTINCT …) FILTER (WHERE pt.id IS NOT NULL)` is the windowed
 *     count, which is precisely the old `if (start && post.targets.length === 0)
 *     continue`. A post is counted in a window only if it published a target
 *     inside it.
 * Views sum `PlatformPost.viewCount` over the joined targets; a target with no
 * PlatformPost contributes nothing, matching the old `?? 0`.
 */
async function aggregatePostStats(
  memberIds: readonly string[],
  start: Date | null,
): Promise<MemberPostStats[]> {
  // The window predicate belongs to the JOIN, not the WHERE — see the docblock.
  const targetWindow = start
    ? Prisma.sql`AND pt."publishedAt" IS NOT NULL AND pt."publishedAt" >= ${start}`
    : Prisma.empty;
  // `start` also decides WHICH count is the video count.
  const videoCount = start
    ? Prisma.sql`COUNT(DISTINCT sp."id") FILTER (WHERE pt."id" IS NOT NULL)`
    : Prisma.sql`COUNT(DISTINCT sp."id")`;

  const rows = await prisma.$queryRaw<
    Array<{ userId: string; videoCount: bigint; totalViews: bigint }>
  >`
    SELECT sp."userId"                                  AS "userId",
           ${videoCount}                                AS "videoCount",
           COALESCE(SUM(pp."viewCount"), 0)             AS "totalViews"
      FROM "ScheduledPost" sp
      LEFT JOIN "PostTarget" pt
        ON pt."scheduledPostId" = sp."id"
       AND pt."status" = 'PUBLISHED'
       ${targetWindow}
      LEFT JOIN "PlatformPost" pp
        ON pp."id" = pt."platformPostId"
     WHERE sp."userId" IN (${Prisma.join(memberIds)})
       AND sp."status" = 'PUBLISHED'
     GROUP BY sp."userId"
  `;

  // Postgres returns COUNT/SUM as bigint; Number() is safe well past any real
  // view total (2^53 views would be 9 quadrillion).
  return rows.map((r) => ({
    userId: r.userId,
    videoCount: Number(r.videoCount),
    totalViews: Number(r.totalViews),
  }));
}

/**
 * Aggregate each member's PUBLISHED activity across ALL their campaigns/brands.
 *
 * - videos: PUBLISHED ScheduledPost grouped by `userId` (NO campaignId filter).
 * - views: sum of linked `PlatformPost.viewCount` (missing → 0). When `window`
 *   is set, only published targets inside the window count.
 * - brands: distinct brand names across the member's campaigns (brandId != null,
 *   excluding the community org itself so the community isn't listed as a brand).
 * - NEVER reads money.
 *
 * `seeds` carries the member identity (name/image) so members appear even with
 * zero published posts — the result preserves the `seeds` ordering before any
 * caller-side sort.
 */
export async function aggregateMembers(
  seeds: ReadonlyArray<MemberSeed>,
  communityId: string,
  window: LeaderboardWindow = "all",
): Promise<CommunityMemberRow[]> {
  const memberIds = seeds.map((s) => s.creatorId);
  if (memberIds.length === 0) return [];

  const start = windowStart(window);

  const [postStats, brandCampaigns] = await Promise.all([
    // Published videos across ALL the members' campaigns — grouped by userId,
    // never a single campaignId (BUG A fix). View counts come from each post's
    // PostTarget rows; windowing filters targets by publishedAt.
    aggregatePostStats(memberIds, start),

    // Distinct brands + distinct campaign names each member works with. Brands
    // only count campaigns attached to a brand (brandId != null), excluding the
    // community org itself (a leader org, not a "brand they're working with").
    // Campaign names cover every campaign the member owns (FIX 2).
    prisma.campaign.findMany({
      where: { userId: { in: memberIds } },
      select: {
        userId: true,
        name: true,
        brandId: true,
        brand: { select: { brandName: true } },
      },
    }),
  ]);

  const stats = new Map<
    string,
    {
      totalViews: number;
      videoCount: number;
      brands: Set<string>;
      campaigns: Set<string>;
    }
  >();
  for (const id of memberIds) {
    stats.set(id, {
      totalViews: 0,
      videoCount: 0,
      brands: new Set<string>(),
      campaigns: new Set<string>(),
    });
  }

  for (const row of postStats) {
    const entry = stats.get(row.userId);
    if (!entry) continue;
    entry.videoCount = row.videoCount;
    entry.totalViews = row.totalViews;
  }

  for (const campaign of brandCampaigns) {
    const entry = stats.get(campaign.userId);
    if (!entry) continue;
    const brandName =
      campaign.brandId && campaign.brandId !== communityId
        ? campaign.brand?.brandName
        : undefined;
    if (brandName) entry.brands.add(brandName);
    if (campaign.name) entry.campaigns.add(campaign.name);
  }

  // `image` is resolved HERE, where seeds become rows, and NOT in the route.
  // `buildLeaderboard` below maps over these same rows, so both the `members`
  // table and the `leaderboard` in the response get the resolved value from one
  // edit. `User.image` is dual-format — a full https URL (Google OAuth) or the
  // BARE storage key `avatars/<id>/profile.jpg` that POST /api/user/avatar
  // writes — and a bare key in an <img src> resolves against the CURRENT ROUTE,
  // 404s, and paints a broken-image glyph (owner report, 2026-08-24).
  return Promise.all(
    seeds.map(async (seed) => {
      const entry = stats.get(seed.creatorId) ?? {
        totalViews: 0,
        videoCount: 0,
        brands: new Set<string>(),
        campaigns: new Set<string>(),
      };
      const brands = Array.from(entry.brands).sort((a, b) =>
        a.localeCompare(b),
      );
      const campaignNames = Array.from(entry.campaigns).sort((a, b) =>
        a.localeCompare(b),
      );
      return {
        creatorId: seed.creatorId,
        name: seed.name,
        image: await resolveDisplayImage(seed.image),
        totalViews: entry.totalViews,
        videoCount: entry.videoCount,
        brandCount: brands.length,
        brands,
        campaigns: campaignNames,
        campaignCount: campaignNames.length,
      };
    }),
  );
}

/**
 * Rank members by total views in the given window, descending. Built from the
 * same {@link aggregateMembers} rollup so views/videoCount stay consistent with
 * the member table. No money.
 */
export function buildLeaderboard(
  rows: ReadonlyArray<CommunityMemberRow>,
): CommunityLeaderboardEntry[] {
  return [...rows]
    .sort((a, b) => b.totalViews - a.totalViews)
    .map((row, index) => ({
      rank: index + 1,
      creatorId: row.creatorId,
      name: row.name,
      image: row.image,
      totalViews: row.totalViews,
      videoCount: row.videoCount,
    }));
}
