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
 * - `totalViews` sums each same-video group's best platform copy.
 * - `videosPosted` counts the same groups the creator's Videos card shows.
 * - `allCopiesViews` preserves the deduped all-platform sum for CPM only.
 */
import { prisma } from "@/lib/prisma";
import { dedupePlatformPosts } from "@/lib/platform-post-identity";
import { SAME_VIDEO_SELECT, groupSameVideoRows, type SameVideoPostRow } from "@/lib/org/same-video-rows";

export interface MemberViewStats {
  /** Number of same-video groups, matching the Videos card. */
  videosPosted: number;
  /** Sum of each group's best-copy views. */
  totalViews: number;
  /** Deduped all-platform sum, retained for CPM denominators. */
  allCopiesViews: number;
}

export interface MemberViewAggregate {
  /** creatorId → their stats (only creators with ≥1 PlatformPost appear). */
  byCreator: Map<string, MemberViewStats>;
  totalViews: number;
  allCopiesViews: number;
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
): Promise<Pick<MemberViewAggregate, "byCreator">> {
  if (creatorIds.length === 0) return { byCreator: new Map() };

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
    select: SAME_VIDEO_SELECT,
  });

  // Every caller reads only per-creator stats: skip the org-wide pass.
  return countMemberViewStats(posts, { orgWide: false });
}

/** The minimum a PlatformPost row needs for {@link countMemberViewStats}. */
export type CountablePlatformPost = SameVideoPostRow;

/**
 * The ONE counting rule over an already-selected post set. PURE. Exported so a
 * caller that must select its own population (the brand roster reads the
 * DISPLAY lens) counts exactly the way this module does, instead of keeping a
 * hand copy that drifts (#1155).
 *
 * Group ALL rows before choosing best copies so no identity edge is lost.
 * A media id two members share (an IG collab) counts for EACH creator, the same as each creator's own detail page. The
 * org-wide totals collapse across creators, so the shared media is one video.
 */
export function countMemberViewStats(
  posts: readonly CountablePlatformPost[],
  opts: { orgWide: false },
): Pick<MemberViewAggregate, "byCreator">;
export function countMemberViewStats(
  posts: readonly CountablePlatformPost[],
  opts?: { orgWide?: true },
): MemberViewAggregate;
/**
 * `{ orgWide: false }` skips the org-wide grouping pass for callers that read
 * only `byCreator` (brand roster, creator shares, top creators).
 * ponytail: the org pass is a second groupSameVideo over every row — measured
 * 100k rows: 1.35 s / +170 MB with it vs 0.19 s / +23 MB without. Upgrade
 * path if a caller needs both at that size: derive org totals by grouping the
 * per-creator groups' representatives instead of re-grouping all rows.
 */
export function countMemberViewStats(
  posts: readonly CountablePlatformPost[],
  opts?: { orgWide?: boolean },
): Pick<MemberViewAggregate, "byCreator"> | MemberViewAggregate {
  const byCreator = new Map<string, MemberViewStats>();
  const postsByCreator = new Map<string, CountablePlatformPost[]>();
  for (const p of posts) {
    const list = postsByCreator.get(p.connectedAccount.userId) ?? [];
    list.push(p);
    postsByCreator.set(p.connectedAccount.userId, list);
  }
  const count = (rows: readonly CountablePlatformPost[]): MemberViewStats => {
    const groups = groupSameVideoRows(rows);
    return {
      videosPosted: groups.length,
      totalViews: groups.reduce((sum, group) => sum + group.totals.views, 0),
      allCopiesViews: dedupePlatformPosts(rows).reduce((sum, row) => sum + (row.viewCount ?? 0), 0),
    };
  };
  for (const [creatorId, list] of postsByCreator) {
    byCreator.set(creatorId, count(list));
  }
  if (opts?.orgWide === false) return { byCreator };

  const totals = count(posts);
  return {
    byCreator,
    totalViews: totals.totalViews,
    totalVideos: totals.videosPosted,
    allCopiesViews: totals.allCopiesViews,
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
