/**
 * CREATOR-FACING community member-view aggregation (NO money).
 *
 * Builds the RANKED per-member rows behind the member view: each member's total
 * views, de-duped video count, avg views, posting cadence, engagement rate,
 * follower count, the platforms they post to, and their individual videos
 * (thumbnail + per-video views/engagement).
 *
 * NOT peer-visible output (owner, 2026-08-08 — "remove them being able to see
 * the other members analytics"). This pass still runs for the WHOLE community
 * because it is what yields the viewer's own row, the viewer's rank, and the
 * community-wide totals — but `app/api/community/[communityId]/members-view`
 * projects every OTHER member down to the narrow `MemberLeaderboardEntry`
 * (rank · identity · totalViews · videoCount · isViewer) before serializing.
 * Adding a metric here does not expose it to peers; see that route's derived
 * no-peer-metrics test, which bans exactly the fields the peer entry does not
 * declare, so the ban list widens automatically.
 *
 * REUSES the existing VIEW/metrics infra — it does NOT rebuild it:
 *  - video count + total views come from the shared counting rule
 *    (`countMemberViewStats`, the same rule the leader and brand dashboards
 *    use) run over the SAME rows as the drill-down tiles.
 *  - engagement / platforms / cadence / per-video rows come from ONE
 *    `platformPost.findMany` scan over the members' connected accounts
 *    (`disconnectedAt: null`), mirroring `lib/community/dashboard/creators-health.ts`.
 *  - followers come from `connectedAccount.followersCount`.
 *
 * Money MUST NEVER reach this path. This module reads NO money column
 * (no paymentPerVideo*, no manualEarningsOverride, no Payment model) and the
 * returned shapes carry no earnings field BY DESIGN. It deliberately does NOT
 * import the leader earnings aggregators (`aggregateMemberEarnings`). See
 * docs/plans/community-feature.md.
 */
import { prisma } from "@/lib/prisma";
import { selfHealingThumbUrl } from "@/lib/inspiration/thumbnail-proxy";
import { resolveDisplayImage } from "@/lib/resolve-image";
import { countMemberViewStats } from "@/lib/brand-view-stats";
import { dedupePlatformPosts } from "@/lib/platform-post-identity";
import { SAME_VIDEO_SELECT, groupSameVideoRows } from "@/lib/org/same-video-rows";
import type {
  MemberLeaderboardRow,
  MemberVideo,
} from "@/lib/community/member-view/types";

/**
 * Creator ids of every member of this community (a creator with a
 * `BrandMembership` to the community org). Membership is automatic — no consent.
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

/** Per-member accumulators built from the single PlatformPost scan. Money-free. */
interface MemberAccumulator {
  interactions: number; // likes + comments across all posts
  views: number; // raw view sum across all posts (engagement denominator)
  platforms: Set<string>;
  firstPostedAt: Date | null;
  lastPostedAt: Date | null;
  postCount: number; // dated posts (cadence numerator span uses first/last)
}

function emptyAccumulator(): MemberAccumulator {
  return {
    interactions: 0,
    views: 0,
    platforms: new Set<string>(),
    firstPostedAt: null,
    lastPostedAt: null,
    postCount: 0,
  };
}

/** (likes + comments) / views; 0 when there are no views (avoids div-by-zero). */
function engagementRate(interactions: number, views: number): number {
  return views > 0 ? interactions / views : 0;
}

/**
 * Posting cadence in videos/week over the member's active span (first → last
 * post). Returns 0 when fewer than 2 dated posts (no span to measure). The span
 * is clamped to a minimum of 1 day so a same-day burst doesn't divide by ~0.
 */
function postsPerWeek(
  postCount: number,
  first: Date | null,
  last: Date | null,
): number {
  if (postCount < 2 || !first || !last) return 0;
  const spanMs = Math.max(last.getTime() - first.getTime(), 24 * 60 * 60 * 1000);
  const weeks = spanMs / (7 * 24 * 60 * 60 * 1000);
  return postCount / weeks;
}

/**
 * Build the money-free, ranked leaderboard rows for a community's members.
 *
 * @param memberIds  every member's creatorId (from {@link getCommunityMemberIds}).
 * @param viewerId   the creator viewing the board — their row is flagged `isViewer`.
 *
 * Each member appears even with zero content (freshly joined creators still
 * render). Rows are sorted by total views (desc), ties broken on videoCount then
 * name, and assigned a 1-based rank.
 */
export async function aggregateMemberLeaderboard(
  memberIds: readonly string[],
  viewerId: string,
): Promise<MemberLeaderboardRow[]> {
  if (memberIds.length === 0) return [];

  const ids = [...memberIds];

  // Three independent reads in parallel: identities, one PlatformPost scan for
  // the view stats, engagement, platforms, cadence and per-video rows, and the
  // connected accounts (followers).
  const [members, posts, accounts] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true, image: true },
    }),
    prisma.platformPost.findMany({
      where: {
        // Deliberately NO markedIrrelevantAt filter: "Mark Irrelevant" is a
        // BRAND lens, and the member view is the creator-facing coaching lens
        // across ALL the member's brands — a creator's own video list / reach
        // is not any one brand's to scrub.
        connectedAccount: { userId: { in: ids }, disconnectedAt: null },
      },
      // Every grouping edge (cross-provider identity included), so the
      // drill-down groups exactly like the shared view stats.
      select: { ...SAME_VIDEO_SELECT, mediaUrl: true, caption: true },
    }),
    prisma.connectedAccount.findMany({
      where: { userId: { in: ids }, disconnectedAt: null },
      select: { userId: true, followersCount: true },
    }),
  ]);

  // Single scan → per-member accumulators (engagement, platforms, cadence span).
  const accByMember = new Map<string, MemberAccumulator>();
  for (const id of ids) accByMember.set(id, emptyAccumulator());

  // Collapse the same real-world post fetched under two providers before the
  // scan: engagement and cadence read one row as one post.
  for (const p of dedupePlatformPosts(posts)) {
    const acc = accByMember.get(p.connectedAccount.userId);
    if (!acc) continue;
    const views = p.viewCount ?? 0;
    const likes = p.likeCount ?? 0;
    const comments = p.commentCount ?? 0;

    acc.views += views;
    acc.interactions += likes + comments;
    acc.platforms.add(p.platform);

    if (p.postedAt) {
      acc.postCount += 1;
      if (!acc.firstPostedAt || p.postedAt < acc.firstPostedAt) {
        acc.firstPostedAt = p.postedAt;
      }
      if (!acc.lastPostedAt || p.postedAt > acc.lastPostedAt) {
        acc.lastPostedAt = p.postedAt;
      }
    }
  }

  // Drill-down: one tile per same-video group over ALL the member's rows (not
  // the deduped scan: a dropped twin can hold the UnifiedVideo / scheduled-post
  // edge), each at its best copy. Tiles sum to totalViews; count = videosPosted.
  const videosByMember = new Map<string, MemberVideo[]>();
  const rowsByMember = new Map<string, typeof posts>();
  for (const p of posts) {
    const list = rowsByMember.get(p.connectedAccount.userId) ?? [];
    list.push(p);
    rowsByMember.set(p.connectedAccount.userId, list);
  }
  for (const [memberId, list] of rowsByMember) {
    videosByMember.set(
      memberId,
      groupSameVideoRows(list).map((g): MemberVideo => {
        const p = g.representative.raw;
        const { views, likes, comments } = g.totals;
        return {
          id: p.id,
          platform: p.platform,
          // Self-healing route (re-fetches an expired IG/TikTok mediaUrl).
          // Was the RAW signed mediaUrl — expired + hotlink-403'd = broken icon.
          thumbnailUrl: selfHealingThumbUrl(p.id, "PLATFORM_POST", p.mediaUrl),
          caption: p.caption ?? null,
          views,
          likes,
          comments,
          engagementRate: engagementRate(likes + comments, views),
          postedAt: p.postedAt ? p.postedAt.toISOString() : null,
        };
      }),
    );
  }

  // Header stats from the SAME rows as the tiles (one read), so a sync landing
  // between two reads can never make the tiles disagree with totalViews.
  const viewStats = countMemberViewStats(posts, { orgWide: false });

  // Followers per member (sum across their currently-connected accounts).
  const followersByMember = new Map<string, number>();
  for (const a of accounts) {
    followersByMember.set(
      a.userId,
      (followersByMember.get(a.userId) ?? 0) + (a.followersCount ?? 0),
    );
  }

  // Resolve display images (signed URLs / pass-through) in parallel.
  const resolvedImages = await Promise.all(
    members.map((m) => resolveDisplayImage(m.image)),
  );
  const imageById = new Map<string, string | null>();
  members.forEach((m, i) => imageById.set(m.id, resolvedImages[i]));
  const nameById = new Map<string, string | null>();
  for (const m of members) nameById.set(m.id, m.name);

  // Build one row per member (every member, even zero-content ones).
  const rows = ids.map((id): Omit<MemberLeaderboardRow, "rank"> => {
    const acc = accByMember.get(id) ?? emptyAccumulator();
    const stats = viewStats.byCreator.get(id);
    const totalViews = stats?.totalViews ?? 0;
    // Newest videos first for the drill-down (same-video groups above).
    const videos = [...(videosByMember.get(id) ?? [])]
      .sort((a, b) => {
        const at = a.postedAt ? Date.parse(a.postedAt) : 0;
        const bt = b.postedAt ? Date.parse(b.postedAt) : 0;
        return bt - at;
      });
    // videoCount IS the drill-down tile count (= stats.videosPosted over the
    // same rows), so the leaderboard count always matches the drill-down.
    const videoCount = videos.length;
    return {
      creatorId: id,
      name: nameById.get(id) ?? null,
      image: imageById.get(id) ?? null,
      platforms: Array.from(acc.platforms).sort(),
      totalViews,
      videoCount,
      avgViews: videoCount > 0 ? totalViews / videoCount : 0,
      postsPerWeek: postsPerWeek(
        acc.postCount,
        acc.firstPostedAt,
        acc.lastPostedAt,
      ),
      engagementRate: engagementRate(acc.interactions, acc.views),
      followers: followersByMember.get(id) ?? 0,
      isViewer: id === viewerId,
      videos,
    };
  });

  // Rank by total views (desc); ties → videoCount (desc) → name.
  return rows
    .sort((a, b) => {
      if (b.totalViews !== a.totalViews) return b.totalViews - a.totalViews;
      if (b.videoCount !== a.videoCount) return b.videoCount - a.videoCount;
      return (a.name ?? "").localeCompare(b.name ?? "");
    })
    .map((row, i) => ({ rank: i + 1, ...row }));
}
