/**
 * CREATOR-FACING per-campaign leaderboard aggregation (NO money).
 *
 * Builds the leaderboard a creator sees of the OTHER creators in the SAME
 * brand-sponsored campaign: each creator's total views, de-duped video count,
 * avg views, engagement rate, the platforms they posted to on this campaign, and
 * their individual videos (thumbnail + per-video views/engagement) for a
 * drill-down — all scoped to THIS campaign only.
 *
 * REUSES the existing VIEW/metrics infra — it does NOT rebuild it:
 *  - the de-duped video count + total reach come from the shared
 *    `aggregateMemberViewStats` (cross-platform UnifiedVideo dedup), the same
 *    helper the community + brand dashboards read, here passed `scopeCampaignId`
 *    so the numbers are THIS campaign's slice and still reconcile.
 *  - engagement / platforms / per-video rows come from ONE `platformPost.findMany`
 *    scan over the campaign's connected accounts (`disconnectedAt: null`,
 *    `campaignId === campaignId`), mirroring `lib/community/member-view/aggregate.ts`.
 *
 * Money MUST NEVER reach this path. This module reads NO money column (no
 * paymentPerVideo*, no manualEarningsOverride, no Payment model) and the returned
 * shapes carry no earnings field BY DESIGN — for the viewer OR their peers. It
 * deliberately does NOT import any earnings aggregator. Scope is THIS campaign
 * only: never another campaign, never the brand's other campaigns.
 */
import { prisma } from "@/lib/prisma";
import { resolveDisplayImage } from "@/lib/resolve-image";
import { aggregateMemberViewStats } from "@/lib/brand-view-stats";
import { selfHealingThumbUrl } from "@/lib/inspiration/thumbnail-proxy";
import type {
  CampaignCreatorRow,
  CampaignCreatorVideo,
} from "@/lib/campaigns/creator-leaderboard/types";

/**
 * Distinct creator ids participating in a campaign = the distinct `userId`s of
 * the connected accounts CURRENTLY attached to it (`disconnectedAt: null`). A
 * creator with a detached account drops out, matching the spec's "creators in a
 * campaign = distinct account.userId on that campaign" definition.
 */
export async function getCampaignCreatorIds(
  campaignId: string,
): Promise<string[]> {
  const accounts = await prisma.connectedAccount.findMany({
    where: { campaignId, disconnectedAt: null },
    select: { userId: true },
    distinct: ["userId"],
  });
  return accounts.map((a) => a.userId);
}

/** Per-creator accumulators built from the single PlatformPost scan. Money-free. */
interface CreatorAccumulator {
  interactions: number; // likes + comments across this campaign's posts
  views: number; // raw view sum (engagement denominator)
  platforms: Set<string>;
  // Drill-down videos, de-duped per UnifiedVideo (cross-platform copies collapse
  // to the best-views row) so the list length equals the displayed videoCount.
  videoGroups: Map<string, { video: CampaignCreatorVideo; views: number }>;
}

function emptyAccumulator(): CreatorAccumulator {
  return {
    interactions: 0,
    views: 0,
    platforms: new Set<string>(),
    videoGroups: new Map(),
  };
}

/** (likes + comments) / views; 0 when there are no views (avoids div-by-zero). */
function engagementRate(interactions: number, views: number): number {
  return views > 0 ? interactions / views : 0;
}

/**
 * Build the money-free, ranked leaderboard rows for ONE campaign's creators.
 *
 * @param campaignId  the campaign whose slice we measure (scopes every read).
 * @param creatorIds  the campaign's distinct participant ids (from
 *                    {@link getCampaignCreatorIds}). Each appears even with zero
 *                    content on this campaign.
 * @param viewerId    the creator viewing the board — their row is flagged `isViewer`.
 *
 * Rows are sorted by total views (desc), ties broken on videoCount then name,
 * and assigned a 1-based rank.
 */
export async function aggregateCampaignCreatorLeaderboard(
  campaignId: string,
  creatorIds: readonly string[],
  viewerId: string,
): Promise<CampaignCreatorRow[]> {
  if (creatorIds.length === 0) return [];

  const ids = [...creatorIds];

  // Three independent reads in parallel: identities, the de-duped view stats
  // (shared helper — scoped to THIS campaign via scopeCampaignId so totals
  // reconcile and never leak the brand's other campaigns), and one PlatformPost
  // scan (also campaign-scoped) for engagement / platforms / per-video rows.
  const [creators, viewStats, posts] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true, image: true },
    }),
    aggregateMemberViewStats(ids, undefined, undefined, campaignId),
    prisma.platformPost.findMany({
      where: {
        // Deliberately NO markedIrrelevantAt filter: "Mark Irrelevant" is a
        // BRAND lens, and this leaderboard is CREATOR-facing (a member sees
        // their campaign peers) — creators keep their posts in their own and
        // peers' video lists even when the brand disowned one.
        connectedAccount: {
          userId: { in: ids },
          disconnectedAt: null,
          campaignId,
        },
      },
      select: {
        id: true,
        platform: true,
        mediaUrl: true,
        caption: true,
        viewCount: true,
        likeCount: true,
        commentCount: true,
        postedAt: true,
        connectedAccount: { select: { userId: true } },
        unifiedVideoLink: { select: { unifiedVideoId: true } },
      },
    }),
  ]);

  // Single scan → per-creator accumulators (engagement, platforms, per-video rows).
  const accByCreator = new Map<string, CreatorAccumulator>();
  for (const id of ids) accByCreator.set(id, emptyAccumulator());

  for (const p of posts) {
    const acc = accByCreator.get(p.connectedAccount.userId);
    if (!acc) continue;
    const views = p.viewCount ?? 0;
    const likes = p.likeCount ?? 0;
    const comments = p.commentCount ?? 0;

    acc.views += views;
    acc.interactions += likes + comments;
    acc.platforms.add(p.platform);

    // One drill-down row per UnifiedVideo (cross-platform copies collapse to one
    // row: the best-views copy's identity, each count's max over the copies); a post with no unified link is its own group. This keeps
    // the drill-down list length equal to the de-duped videoCount.
    const groupKey = p.unifiedVideoLink?.unifiedVideoId ?? `solo:${p.id}`;
    const prevGroup = acc.videoGroups.get(groupKey);
    // One video's figures: each count is its best platform copy's, never the
    // sum (owner 2026-11-03). Views pick the representative copy; likes and
    // comments each take their own max over the group.
    const gLikes = Math.max(likes, prevGroup?.video.likes ?? 0);
    const gComments = Math.max(comments, prevGroup?.video.comments ?? 0);
    if (prevGroup && views <= prevGroup.views) {
      prevGroup.video.likes = gLikes;
      prevGroup.video.comments = gComments;
      prevGroup.video.engagementRate = engagementRate(gLikes + gComments, prevGroup.views);
    } else {
      acc.videoGroups.set(groupKey, {
        views,
        video: {
          id: p.id,
          platform: p.platform,
          // Route through the self-heal proxy: PlatformPost.mediaUrl is an
          // ephemeral IG/TikTok CDN URL that expires in hours, so emit
          // /api/thumbnail (heals + durably mirrors) instead of the raw URL.
          thumbnailUrl: selfHealingThumbUrl(p.id, "PLATFORM_POST", p.mediaUrl),
          caption: p.caption ?? null,
          views,
          likes: gLikes,
          comments: gComments,
          engagementRate: engagementRate(gLikes + gComments, views),
          postedAt: p.postedAt ? p.postedAt.toISOString() : null,
        },
      });
    }
  }

  // Resolve display images (signed URLs / pass-through) in parallel.
  const resolvedImages = await Promise.all(
    creators.map((c) => resolveDisplayImage(c.image)),
  );
  const imageById = new Map<string, string | null>();
  creators.forEach((c, i) => imageById.set(c.id, resolvedImages[i]));
  const nameById = new Map<string, string | null>();
  for (const c of creators) nameById.set(c.id, c.name);

  // Build one row per creator (every participant, even zero-content ones).
  const rows = ids.map((id): Omit<CampaignCreatorRow, "rank"> => {
    const acc = accByCreator.get(id) ?? emptyAccumulator();
    const stats = viewStats.byCreator.get(id);
    const totalViews = stats?.totalViews ?? 0;
    // Newest videos first for the drill-down (de-duped per UnifiedVideo above).
    const videos = [...acc.videoGroups.values()]
      .map((g) => g.video)
      .sort((a, b) => {
        const at = a.postedAt ? Date.parse(a.postedAt) : 0;
        const bt = b.postedAt ? Date.parse(b.postedAt) : 0;
        return bt - at;
      });
    // videoCount IS the de-duped drill-down list length, so the count shown on
    // the leaderboard always matches the number of videos in the drill-down.
    const videoCount = videos.length;
    return {
      creatorId: id,
      name: nameById.get(id) ?? null,
      image: imageById.get(id) ?? null,
      platforms: Array.from(acc.platforms).sort(),
      totalViews,
      videoCount,
      avgViews: videoCount > 0 ? totalViews / videoCount : 0,
      engagementRate: engagementRate(acc.interactions, acc.views),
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
