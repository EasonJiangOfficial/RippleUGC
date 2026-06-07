/**
 * Campaign aggregations for the community-LEADER dashboard (visuals 9–12).
 *
 * The leader places creators into NAMED campaigns; this module rolls the
 * campaign-attributed performance up across ALL members so the leader sees how
 * each campaign / brand is performing.
 *
 * ATTRIBUTION (the leader's core lens): a campaign's attributed content =
 * `ScheduledPost` rows in that campaign (status PUBLISHED, campaignId not null,
 * owned by a member) whose published `PostTarget` links a `PlatformPost`. Views
 * sum the linked `PlatformPost.viewCount`; earnings sum the per-video pay
 * snapshot on that PlatformPost. This is the SAME pay-snapshot source as
 * `aggregateMemberEarnings` (app/api/community/dashboard/aggregate.ts) so a
 * leader sees the same earnings a creator sees.
 *
 * Grouping is by campaign NAME across members (the community is a layer above
 * brands — a campaign name can recur across members' own campaign copies and a
 * shared brand campaign; they roll up to one named row). Brand breakdown rolls
 * the same attributed posts up to the brand's display name.
 *
 * Cross-platform de-dup: one `UnifiedVideo` posted to N platforms is counted as
 * ONE video and paid ONCE (on the MAX views in the group), mirroring
 * `aggregateMemberEarnings`. De-dup is scoped per (member, group) so the same
 * underlying video pays once within each campaign / brand bucket.
 *
 * Money is read-only METRICS, LEADER PATH ONLY — never call this on the
 * member-facing path. All Decimal pay snapshots cross the boundary via `toNum`.
 *
 * See docs/plans/community-dashboard.md and lib/community/dashboard-types.ts.
 */
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";
import type {
  CampaignsData,
  CampaignPerformanceRow,
  CreatorsPerCampaignRow,
  BrandBreakdownRow,
  CampaignLeaderboardEntry,
} from "@/lib/community/dashboard-types";

/** A single view-bonus tier: at >= `views`, the video earns `bonus`. */
interface ViewBonusTier {
  views: number;
  bonus: number;
}

/**
 * Parse a JSON view-bonus snapshot into a typed tier list (defensive).
 * Mirrors `aggregate.ts::parseViewBonuses` — kept local so this lane owns its
 * own logic and never edits the shared aggregate module.
 */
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
 * Pay one video at its locked-in snapshot rate: base pay (gated by a min-views
 * floor) plus the highest matching view-bonus tier (ADD stacks on base, else
 * MAX). Mirrors `aggregate.ts::payForVideo` / `lib/dashboard-earnings.ts`.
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

/** One attributed video resolved from a published target's PlatformPost. */
interface AttributedVideo {
  userId: string;
  views: number;
  pay: number;
  /** UnifiedVideo id for cross-platform de-dup, or null for standalone. */
  unifiedVideoId: string | null;
}

/**
 * A mutable per-group accumulator. Videos are de-duped by UnifiedVideo within
 * the group (keep the max-views row, pay once) so cross-platform copies count
 * as one video and pay once — matching `aggregateMemberEarnings`.
 */
interface GroupAccumulator {
  rawViews: number; // sum of every attributed post's views (reach, no de-dup)
  creators: Set<string>;
  // De-dup state, scoped per (member, unifiedVideoId):
  bestByUnified: Map<string, { views: number; pay: number }>; // key `${userId}::${uvId}`
  standalonePay: number;
  standaloneViews: number;
  videoKeys: Set<string>; // distinct de-duped videos for the video count
}

function newGroup(): GroupAccumulator {
  return {
    rawViews: 0,
    creators: new Set<string>(),
    bestByUnified: new Map(),
    standalonePay: 0,
    standaloneViews: 0,
    videoKeys: new Set<string>(),
  };
}

/**
 * Fold one attributed video into a group, applying cross-platform de-dup. Views
 * for the performance row use raw reach (every platform counts); earnings + the
 * de-duped video count pay/count once per UnifiedVideo (max-views row wins).
 */
function addVideo(group: GroupAccumulator, v: AttributedVideo): void {
  group.rawViews += v.views;
  group.creators.add(v.userId);
  if (v.unifiedVideoId) {
    const key = `${v.userId}::${v.unifiedVideoId}`;
    const prev = group.bestByUnified.get(key);
    if (!prev || v.views > prev.views) {
      group.bestByUnified.set(key, { views: v.views, pay: v.pay });
    }
    group.videoKeys.add(key);
  } else {
    group.standalonePay += v.pay;
    group.standaloneViews += v.views;
    // Each standalone target is its own video; key on a monotonic marker so
    // distinct standalone posts each count once.
    group.videoKeys.add(`standalone::${group.videoKeys.size}`);
  }
}

/** Summed de-duped earnings for a group (cross-platform paid once on best row). */
function groupEarnings(group: GroupAccumulator): number {
  let total = group.standalonePay;
  for (const best of group.bestByUnified.values()) total += best.pay;
  return total;
}

/**
 * Aggregate the four campaign visuals (9–12) across ALL members.
 *
 * @param memberIds resolved community member userIds (via `getCommunityMemberIds`).
 * @returns {@link CampaignsData} — performance (by campaign name, views desc),
 *   creatorsPerCampaign, brand breakdown, and the views-ranked campaign
 *   leaderboard (earnings exposed for client-side re-sort).
 */
export async function aggregateCampaigns(
  memberIds: readonly string[],
): Promise<CampaignsData> {
  const empty: CampaignsData = {
    performance: [],
    creatorsPerCampaign: [],
    brands: [],
    leaderboard: [],
  };
  if (memberIds.length === 0) return empty;

  // Every campaign-attributed published post owned by a member, with each
  // published target's linked PlatformPost (views + pay snapshot + unified link)
  // and the campaign's name + brand identity. No campaignId FILTER — community
  // groups by member userId across ALL their campaigns (BUG A guard).
  const posts = await prisma.scheduledPost.findMany({
    where: {
      userId: { in: [...memberIds] },
      status: "PUBLISHED",
      campaignId: { not: null },
    },
    select: {
      userId: true,
      campaign: {
        select: {
          name: true,
          brandId: true,
          brand: { select: { brandName: true, name: true } },
        },
      },
      targets: {
        where: { status: "PUBLISHED" },
        select: {
          platformPost: {
            select: {
              viewCount: true,
              paymentPerVideoSnapshot: true,
              basePayMinViewsSnapshot: true,
              viewBonusesSnapshot: true,
              viewBonusModeSnapshot: true,
              unifiedVideoLink: { select: { unifiedVideoId: true } },
            },
          },
        },
      },
    },
  });

  const byCampaign = new Map<string, GroupAccumulator>();
  const byBrand = new Map<string, GroupAccumulator>();

  for (const post of posts) {
    const campaignName = post.campaign?.name;
    if (!campaignName) continue;

    const brandLabel = post.campaign?.brandId
      ? (post.campaign.brand?.brandName ?? post.campaign.brand?.name ?? null)
      : null;

    const campaignGroup = byCampaign.get(campaignName) ?? newGroup();
    const brandGroup = brandLabel
      ? (byBrand.get(brandLabel) ?? newGroup())
      : null;

    for (const t of post.targets) {
      const pp = t.platformPost;
      if (!pp) continue;
      const views = pp.viewCount ?? 0;
      const pay = payForVideo(
        views,
        toNum(pp.paymentPerVideoSnapshot),
        pp.basePayMinViewsSnapshot ?? 0,
        parseViewBonuses(pp.viewBonusesSnapshot),
        pp.viewBonusModeSnapshot ?? "REPLACE",
      );
      const video: AttributedVideo = {
        userId: post.userId,
        views,
        pay,
        unifiedVideoId: pp.unifiedVideoLink?.unifiedVideoId ?? null,
      };
      addVideo(campaignGroup, video);
      if (brandGroup) addVideo(brandGroup, video);
    }

    byCampaign.set(campaignName, campaignGroup);
    if (brandLabel && brandGroup) byBrand.set(brandLabel, brandGroup);
  }

  // (9) Per-campaign performance — sorted by views desc, name as tie-break.
  const performance: CampaignPerformanceRow[] = Array.from(byCampaign.entries())
    .map(([campaign, g]) => ({
      campaign,
      views: g.rawViews,
      videos: g.videoKeys.size,
      earnings: groupEarnings(g),
      creatorCount: g.creators.size,
    }))
    .sort((a, b) =>
      b.views !== a.views
        ? b.views - a.views
        : a.campaign.localeCompare(b.campaign),
    );

  // (10) Creators per campaign — projected from performance, by creators desc.
  const creatorsPerCampaign: CreatorsPerCampaignRow[] = performance
    .map((row) => ({
      campaign: row.campaign,
      creatorCount: row.creatorCount,
    }))
    .sort((a, b) =>
      b.creatorCount !== a.creatorCount
        ? b.creatorCount - a.creatorCount
        : a.campaign.localeCompare(b.campaign),
    );

  // (11) Brand breakdown — same attribution rolled up to the brand name, by
  // views desc.
  const brands: BrandBreakdownRow[] = Array.from(byBrand.entries())
    .map(([brand, g]) => ({
      brand,
      views: g.rawViews,
      earnings: groupEarnings(g),
      creatorCount: g.creators.size,
    }))
    .sort((a, b) =>
      b.views !== a.views ? b.views - a.views : a.brand.localeCompare(b.brand),
    );

  // (12) Campaign leaderboard — ranked by views (1-based); earnings exposed so
  // the client can re-sort to "by earnings" without a refetch.
  const leaderboard: CampaignLeaderboardEntry[] = performance.map(
    (row, i) => ({
      rank: i + 1,
      campaign: row.campaign,
      views: row.views,
      earnings: row.earnings,
      videos: row.videos,
    }),
  );

  return { performance, creatorsPerCampaign, brands, leaderboard };
}
