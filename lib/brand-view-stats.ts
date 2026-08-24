/**
 * Per-creator view/video aggregation for the brand + community dashboards.
 *
 * IMPORTANT: the canonical engagement-metrics store is **PlatformPost**
 * (`PlatformPost.viewCount`), populated by the sync paths. `PostTarget.viewCount`
 * is a vestigial, near-always-null column — reading it (as the brand dashboard
 * and creators routes used to) makes every brand/community view total render 0
 * even though the data exists. Mirror the creator dashboard, which already reads
 * PlatformPost via `connectedAccount.userId`.
 *
 * Metrics are aggregated across each member's connected accounts (i.e. ALL their
 * posted content), matching the community model where a brand/community sees a
 * member's total reach rather than a single campaign's slice.
 *
 * - `totalViews` is the raw sum of PlatformPost.viewCount = total cross-platform
 *   reach (a video posted to 3 platforms contributes all 3 platforms' views).
 * - `videosPosted` is a de-duplicated VIDEO count: posts grouped into one
 *   UnifiedVideo (cross-platform) count once; standalone posts count individually.
 */
import { prisma } from "@/lib/prisma";
import { dedupePlatformPosts } from "@/lib/platform-post-identity";

export interface MemberViewStats {
  videosPosted: number;
  totalViews: number;
}

export interface MemberViewAggregate {
  /** creatorId → their stats (only creators with ≥1 PlatformPost appear). */
  byCreator: Map<string, MemberViewStats>;
  totalViews: number;
  totalVideos: number;
}

export async function aggregateMemberViewStats(
  creatorIds: readonly string[],
  /**
   * Optional lower bound on `postedAt` (inclusive) to scope the stats to a time
   * window. Omit for all-time (which also includes posts with a null
   * `postedAt`). When provided, only dated posts on/after `since` are counted.
   */
  since?: Date,
  /**
   * Optional BRAND scope. When set, only posts on accounts attached to a
   * `Campaign` owned by this brand (`connectedAccount.campaign.brandId ===
   * scopeBrandId`) are counted — so a brand dashboard never sees a creator's
   * reach from ANOTHER brand's campaign (or from a campaign-less account).
   * Omit for the community dashboard (counts ALL the member's synced content).
   */
  scopeBrandId?: string,
  /**
   * Optional single-CAMPAIGN scope. When set, only posts on accounts CURRENTLY
   * attached to this exact campaign (`connectedAccount.campaignId ===
   * scopeCampaignId`) are counted — the narrow scope the per-campaign creator
   * leaderboard needs (THIS campaign's slice only, never the brand's other
   * campaigns). Stricter than (and combinable with) `scopeBrandId`; an account
   * detached from the campaign drops out, matching the "creators in a campaign =
   * distinct account.userId on that campaign" definition.
   */
  scopeCampaignId?: string,
  /**
   * Optional upper bound on `postedAt` (inclusive). Used with `since` for
   * explicit custom/cycle dashboard windows; omitted all-time keeps legacy
   * null-postedAt rows included.
   */
  until?: Date,
): Promise<MemberViewAggregate> {
  const byCreator = new Map<string, MemberViewStats>();
  if (creatorIds.length === 0) {
    return { byCreator, totalViews: 0, totalVideos: 0 };
  }

  const posts = await prisma.platformPost.findMany({
    where: {
      connectedAccount: {
        userId: { in: [...creatorIds] },
        disconnectedAt: null,
        ...(scopeBrandId ? { campaign: { brandId: scopeBrandId } } : {}),
        ...(scopeCampaignId ? { campaignId: scopeCampaignId } : {}),
      },
      ...(since || until
        ? {
            postedAt: {
              ...(since ? { gte: since } : {}),
              ...(until ? { lte: until } : {}),
            },
          }
        : {}),
      // "Mark Irrelevant" is a BRAND lens: only the brand-scoped read drops
      // flagged posts. The community (no-scope) AND the campaign-scoped
      // creator-facing leaderboard deliberately keep them — a creator's own
      // reach/video counts are not the brand's to scrub.
      ...(scopeBrandId ? { markedIrrelevantAt: null } : {}),
    },
    select: {
      viewCount: true,
      // Cross-provider identity (lib/platform-post-identity.ts) — the same
      // social account connected through both Outstand and Post for Me syncs
      // the SAME media twice, and nothing here filters on provider.
      platform: true,
      platformPostId: true,
      connectedAccount: { select: { userId: true } },
      unifiedVideoLink: { select: { unifiedVideoId: true } },
    },
  });

  const seenUnifiedByCreator = new Map<string, Set<string>>();
  const globalUnified = new Set<string>();
  let totalViews = 0;
  let globalStandalone = 0;

  // Collapse the same real-world post fetched under two providers BEFORE any
  // counting: `totalViews`, `videosPosted` and `totalVideos` all read one row
  // as one video, so a duplicate row is a duplicate video and (once it carries
  // a reading) duplicate reach.
  for (const p of dedupePlatformPosts(posts)) {
    const creatorId = p.connectedAccount.userId;
    const views = p.viewCount ?? 0;
    totalViews += views;

    const cur = byCreator.get(creatorId) ?? { videosPosted: 0, totalViews: 0 };
    cur.totalViews += views;

    const uvId = p.unifiedVideoLink?.unifiedVideoId ?? null;
    if (uvId) {
      const seen = seenUnifiedByCreator.get(creatorId) ?? new Set<string>();
      if (!seen.has(uvId)) {
        seen.add(uvId);
        cur.videosPosted += 1;
        seenUnifiedByCreator.set(creatorId, seen);
      }
      globalUnified.add(uvId);
    } else {
      cur.videosPosted += 1;
      globalStandalone += 1;
    }
    byCreator.set(creatorId, cur);
  }

  return {
    byCreator,
    totalViews,
    totalVideos: globalUnified.size + globalStandalone,
  };
}

/**
 * Daily view buckets (YYYY-MM-DD → summed views) from PlatformPost.postedAt, for
 * the views-over-time chart. Raw per-post views (no cross-platform de-dup) since
 * this is a reach-over-time trend. `sinceInclusive` bounds the window.
 */
export async function memberViewsByDay(
  creatorIds: readonly string[],
  sinceInclusive: Date,
): Promise<Map<string, number>> {
  const byDay = new Map<string, number>();
  if (creatorIds.length === 0) return byDay;

  const posts = await prisma.platformPost.findMany({
    where: {
      connectedAccount: {
        userId: { in: [...creatorIds] },
        disconnectedAt: null,
      },
      postedAt: { gte: sinceInclusive },
    },
    select: {
      postedAt: true,
      viewCount: true,
      platform: true,
      platformPostId: true,
    },
  });

  for (const p of dedupePlatformPosts(posts)) {
    if (!p.postedAt) continue;
    const key = p.postedAt.toISOString().slice(0, 10);
    byDay.set(key, (byDay.get(key) ?? 0) + (p.viewCount ?? 0));
  }
  return byDay;
}
