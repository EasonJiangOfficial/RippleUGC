/**
 * Creator-health aggregations for the community LEADER dashboard (visuals 5–8).
 *
 * Community is a LAYER ABOVE BRANDS: every rollup here groups by member
 * `userId` across ALL their connected accounts (i.e. ALL their synced content),
 * NEVER a single campaignId. Views/engagement source from `PlatformPost`
 * (`viewCount`/`likeCount`/`commentCount`) over each member's connected
 * accounts (`disconnectedAt: null`), mirroring `lib/brand-view-stats.ts`.
 *
 * Visuals:
 *  - (5) activity — active vs dormant by each member's last PlatformPost.postedAt
 *        (active when within `activeWindowDays`, default 30).
 *  - (6) engagement — per-member (likes + comments) / views; 0 when no views.
 *  - (7) momentum — per-member views in the last 7d vs the prior 7d (most-improved).
 *  - (8) avgViews — per-member totalViews / videoCount (de-duped video count via
 *        `aggregateMemberViewStats`); 0 when no videos.
 *
 * This module carries NO money — engagement/momentum/avg-views are money-free
 * metrics. It is still leader-scoped (called only from the leader dashboard
 * route alongside the earnings bundles), but contains no pay-snapshot reads.
 *
 * All numeric fields coalesce null views/likes/comments to 0 (totals never NaN).
 * See docs/plans/community-dashboard.md.
 */
import { prisma } from "@/lib/prisma";
import { aggregateMemberViewStats } from "@/lib/brand-view-stats";
import { dedupePlatformPosts } from "@/lib/platform-post-identity";
import type {
  ActivitySplit,
  EngagementRow,
  MomentumRow,
  AvgViewsRow,
  CreatorsHealthData,
} from "@/lib/community/dashboard-types";

/** Identity passed in so rows render labels without re-querying `User`. */
interface MemberIdentity {
  creatorId: string;
  name: string | null;
  image: string | null;
}

/** Per-member running accumulators built from the single PlatformPost scan. */
interface HealthAccumulator {
  lastPostedAt: Date | null;
  views: number;
  interactions: number; // likes + comments
  recentViews: number; // last 7d
  priorViews: number; // the 7d before that
}

function emptyAccumulator(): HealthAccumulator {
  return {
    lastPostedAt: null,
    views: 0,
    interactions: 0,
    recentViews: 0,
    priorViews: 0,
  };
}

/** UTC start-of-day `daysAgo` days back (today inclusive when daysAgo === 0). */
function utcDaysAgo(daysAgo: number): Date {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - daysAgo);
  return d;
}

/** Rounded percent change vs prior; null when prior is 0 (avoids div-by-zero). */
function deltaPct(recent: number, prior: number): number | null {
  if (prior === 0) return null;
  return Math.round(((recent - prior) / prior) * 100);
}

function directionFor(delta: number): "up" | "down" | "flat" {
  if (delta > 0) return "up";
  if (delta < 0) return "down";
  return "flat";
}

/**
 * Build the four creator-health visuals for a community's members.
 *
 * One `platformPost.findMany` over the members' connected accounts powers
 * activity/engagement/momentum; avg-views reuses `aggregateMemberViewStats`
 * for the de-duped video count. The `members` identity list seeds the label
 * maps so EVERY member appears (even those with zero content), and is also the
 * universe for the active/dormant split.
 */
export async function aggregateCreatorsHealth(
  memberIds: readonly string[],
  members: ReadonlyArray<MemberIdentity>,
  activeWindowDays = 30,
  /**
   * Optional BRAND scope. When set, activity/engagement/momentum/avg-views are
   * computed ONLY from posts on accounts attached to this brand's own campaigns
   * (`connectedAccount.campaign.brandId === scopeBrandId`), so a brand sees a
   * shared creator's health on ITS content, not their cross-brand activity.
   * Omit for the community dashboard (ALL the member's synced content).
   */
  scopeBrandId?: string,
  /**
   * Optional single-CAMPAIGN scope. When set, every rollup counts ONLY posts on
   * accounts CURRENTLY attached to this exact campaign
   * (`connectedAccount.campaignId === scopeCampaignId`) — the per-campaign
   * creator-analytics slice (THIS campaign only, never the cohort's other
   * campaigns or brands). Stricter than (and combinable with) `scopeBrandId`.
   * Community/brand callers omit it and stay byte-identical.
   */
  scopeCampaignId?: string,
): Promise<CreatorsHealthData> {
  const total = members.length;

  if (memberIds.length === 0 || total === 0) {
    return {
      activity: { activeWindowDays, active: 0, dormant: total, total },
      engagement: [],
      momentum: [],
      avgViews: [],
    };
  }

  // Time windows for activity + momentum (UTC start-of-day boundaries).
  const activeSince = utcDaysAgo(activeWindowDays - 1); // inclusive of today
  const recentStart = utcDaysAgo(6); // last 7d (today + 6 prior days)
  const priorStart = utcDaysAgo(13); // the 7d before that

  // Identity map seeds every member so zero-content creators still render.
  const identityById = new Map<string, MemberIdentity>();
  for (const m of members) identityById.set(m.creatorId, m);

  const [posts, viewStats] = await Promise.all([
    prisma.platformPost.findMany({
      where: {
        connectedAccount: {
          userId: { in: [...memberIds] },
          disconnectedAt: null,
          ...(scopeBrandId ? { campaign: { brandId: scopeBrandId } } : {}),
          ...(scopeCampaignId ? { campaignId: scopeCampaignId } : {}),
        },
        // BRAND lens only: marked-irrelevant posts drop out of the brand's
        // activity/engagement/momentum stats. No-scope readers keep them.
        ...(scopeBrandId ? { markedIrrelevantAt: null } : {}),
      },
      select: {
        viewCount: true,
        likeCount: true,
        commentCount: true,
        postedAt: true,
        // Cross-provider identity (lib/platform-post-identity.ts).
        platform: true,
        platformPostId: true,
        connectedAccount: { select: { userId: true } },
      },
    }),
    aggregateMemberViewStats(memberIds, undefined, scopeBrandId, scopeCampaignId),
  ]);

  // Single scan → per-member accumulators (last post, lifetime views/engagement,
  // and the two momentum windows).
  const accByMember = new Map<string, HealthAccumulator>();
  // Collapse the same real-world post fetched under two providers before the
  // scan: lifetime views, engagement and both momentum windows all read one
  // row as one post.
  for (const p of dedupePlatformPosts(posts)) {
    const creatorId = p.connectedAccount.userId;
    const acc = accByMember.get(creatorId) ?? emptyAccumulator();
    const views = p.viewCount ?? 0;

    acc.views += views;
    acc.interactions += (p.likeCount ?? 0) + (p.commentCount ?? 0);

    if (p.postedAt) {
      if (!acc.lastPostedAt || p.postedAt > acc.lastPostedAt) {
        acc.lastPostedAt = p.postedAt;
      }
      if (p.postedAt >= recentStart) {
        acc.recentViews += views;
      } else if (p.postedAt >= priorStart) {
        acc.priorViews += views;
      }
    }

    accByMember.set(creatorId, acc);
  }

  // (5) Activity — a member is active when their last post is within the window.
  let active = 0;
  for (const m of members) {
    const last = accByMember.get(m.creatorId)?.lastPostedAt ?? null;
    if (last && last >= activeSince) active += 1;
  }
  const activity: ActivitySplit = {
    activeWindowDays,
    active,
    dormant: total - active,
    total,
  };

  // (6) Engagement — (likes + comments) / views per member, 0 when no views.
  const engagement: EngagementRow[] = members
    .map((m): EngagementRow => {
      const acc = accByMember.get(m.creatorId);
      const views = acc?.views ?? 0;
      const interactions = acc?.interactions ?? 0;
      return {
        creatorId: m.creatorId,
        name: m.name,
        image: m.image,
        views,
        interactions,
        rate: views > 0 ? interactions / views : 0,
      };
    })
    .sort((a, b) => b.rate - a.rate);

  // (7) Momentum — last-7d vs prior-7d views per member; sort by |delta| desc.
  const momentum: MomentumRow[] = members
    .map((m): MomentumRow => {
      const acc = accByMember.get(m.creatorId);
      const recentViews = acc?.recentViews ?? 0;
      const priorViews = acc?.priorViews ?? 0;
      const delta = recentViews - priorViews;
      return {
        creatorId: m.creatorId,
        name: m.name,
        image: m.image,
        recentViews,
        priorViews,
        delta,
        deltaPct: deltaPct(recentViews, priorViews),
        direction: directionFor(delta),
      };
    })
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));

  // (8) Avg views per video — de-duped video count from aggregateMemberViewStats.
  const avgViews: AvgViewsRow[] = members
    .map((m): AvgViewsRow => {
      const stats = viewStats.byCreator.get(m.creatorId);
      const totalViews = stats?.totalViews ?? 0;
      const videoCount = stats?.videosPosted ?? 0;
      return {
        creatorId: m.creatorId,
        name: m.name,
        image: m.image,
        totalViews,
        videoCount,
        avgViews: videoCount > 0 ? totalViews / videoCount : 0,
      };
    })
    .sort((a, b) => b.avgViews - a.avgViews);

  return { activity, engagement, momentum, avgViews };
}
