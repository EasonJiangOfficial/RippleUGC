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
 * sum the linked `PlatformPost.viewCount`; earnings apply the campaign's CURRENT
 * pay rate (base/min/bonus from the Campaign row, NOT a per-post snapshot),
 * OVERRIDE-FIRST when the linked PlatformPost carries a `manualEarningsOverride`.
 * This is the SAME current-rate basis as `aggregateMemberEarnings`
 * (app/api/community/dashboard/aggregate.ts) so a leader sees the same earnings
 * a creator sees.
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
 * member-facing path. All Decimal pay rates/overrides cross the boundary via
 * `toNum`.
 *
 * See docs/plans/community-dashboard.md and lib/community/dashboard-types.ts.
 */
import { prisma } from "@/lib/prisma";
import { toNum, toNumOrNull } from "@/lib/money";
import { computeCpmPay, type CpmTier } from "@/lib/pay-cpm";
import type { CampaignConfig } from "@/lib/dashboard-earnings";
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
 * Parse a JSON view-bonus config into a typed tier list (defensive).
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

/** The two pay lanes of one video, kept UNCOMPOSED (Bugbot, PR #341). */
interface PayLanes {
  /** Base pay + view-bonus lane (per-video tier, the pre-existing basis). */
  baseBonus: number;
  /** Marginal CPM lane (lib/pay-cpm.ts). */
  cpm: number;
}

/**
 * Pay lanes for one video at the campaign's CURRENT rate: base pay (gated by
 * a min-views floor) plus the highest matching view-bonus tier (ADD stacks on
 * base, else MAX), and the CPM component — returned SEPARATELY. cpmMode
 * REPLACE is non-additive (max), so composing per video then summing inflates
 * totals (sum of maxes >= max of sums) and disagrees with the canonical
 * computeAggregatePay member rollups; composition happens once per DEAL in
 * `groupEarnings`. Mirrors `lib/dashboard-earnings::payLanesForVideo`.
 */
function payLanesForVideo(views: number, config: CampaignConfig): PayLanes {
  const basePay =
    config.basePayMinViews > 0 && views < config.basePayMinViews
      ? 0
      : config.paymentPerVideo;
  let bonus = 0;
  if (views > 0 && config.viewBonuses.length > 0) {
    const sorted = [...config.viewBonuses].sort((a, b) => a.views - b.views);
    for (const tier of sorted) if (views >= tier.views) bonus = tier.bonus;
  }
  const cpm = toNum(
    computeCpmPay(views, {
      ratePerUnit: config.cpmRate ?? null,
      viewUnit: config.cpmViewUnit ?? 1000,
      capViews: config.cpmCapViews ?? null,
      tiers: config.cpmTiers ?? [],
      minViews: config.cpmMinViews ?? null,
    }),
  );
  const baseBonus =
    bonus > 0
      ? config.viewBonusMode === "ADD"
        ? basePay + bonus
        : Math.max(basePay, bonus)
      : basePay;
  return { baseBonus, cpm };
}

/**
 * Compose a deal's summed lanes — ONCE per deal, mirroring
 * lib/pay-aggregate computeAggregatePay: ADD = CPM on top; REPLACE = the
 * better of the two lanes. Under the bonus-type exclusivity rule (view
 * bonuses XOR CPM) this agrees with the canonical member rollup exactly;
 * grandfathered both-lane deals keep the pre-existing per-video bonus basis
 * inside `baseBonus`.
 */
function composeDeal(deal: DealLanes): number {
  const lanes =
    deal.cpmMode === "REPLACE"
      ? Math.max(deal.baseBonus, deal.cpm)
      : deal.baseBonus + deal.cpm;
  return lanes + deal.overrides;
}

/** One attributed video resolved from a published target's PlatformPost. */
interface AttributedVideo {
  userId: string;
  views: number;
  /** Uncomposed pay lanes at the deal's current rate. */
  lanes: PayLanes;
  /**
   * Deal identity for lane composition: one member × one campaign config.
   * Within a campaign group every video of a member shares one deal; brand
   * groups span campaigns, so the key carries the campaign too.
   */
  dealKey: string;
  /** The deal's CPM composition mode (rides with the dealKey). */
  cpmMode: string;
  /** Manual per-video override (override-first), or null. */
  override: number | null;
  /** UnifiedVideo id for cross-platform de-dup, or null for standalone. */
  unifiedVideoId: string | null;
  /** Excluded from earnings — still a real video with views, but pays $0. */
  excluded: boolean;
}

/** Per-deal lane sums; composed once by `composeDeal`. */
interface DealLanes {
  cpmMode: string;
  baseBonus: number;
  cpm: number;
  /** Overridden videos bypass the lanes entirely (canonical overrideSum). */
  overrides: number;
}

/**
 * A mutable per-group accumulator. Videos are de-duped by UnifiedVideo within
 * the group (keep the max-views row, pay once) so cross-platform copies count
 * as one video and pay once — matching `aggregateMemberEarnings`.
 */
interface GroupAccumulator {
  rawViews: number; // sum of every attributed post's views (reach, no de-dup)
  creators: Set<string>;
  // De-dup state, scoped per (member, unifiedVideoId). `override` is the
  // group's manual override (override-first) — any row's non-null override wins.
  bestByUnified: Map<
    string,
    {
      views: number;
      lanes: PayLanes;
      dealKey: string;
      cpmMode: string;
      override: number | null;
    }
  >; // key `${userId}::${uvId}`
  /** Standalone videos' lane/override sums, accumulated per deal directly. */
  deals: Map<string, DealLanes>;
  standaloneViews: number;
  videoKeys: Set<string>; // distinct de-duped videos for the video count
}

function newGroup(): GroupAccumulator {
  return {
    rawViews: 0,
    creators: new Set<string>(),
    bestByUnified: new Map(),
    deals: new Map(),
    standaloneViews: 0,
    videoKeys: new Set<string>(),
  };
}

/** Fold one paying video's lanes (or its override) into a deals map. */
function addToDeal(
  deals: Map<string, DealLanes>,
  dealKey: string,
  cpmMode: string,
  lanes: PayLanes,
  override: number | null,
): void {
  const prev =
    deals.get(dealKey) ?? ({ cpmMode, baseBonus: 0, cpm: 0, overrides: 0 } as DealLanes);
  // Canonical override semantics (computeAggregatePay): an overridden video
  // contributes its override OUTSIDE the lane composition and nothing to the
  // lanes; everything else feeds the lane sums.
  const next =
    override !== null
      ? { ...prev, overrides: prev.overrides + override }
      : {
          ...prev,
          baseBonus: prev.baseBonus + lanes.baseBonus,
          cpm: prev.cpm + lanes.cpm,
        };
  deals.set(dealKey, next);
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
    group.videoKeys.add(key); // a video counts even when excluded from earnings
    if (v.excluded) return; // ...but it pays $0 (match the members table)
    const prev = group.bestByUnified.get(key);
    // Best-views row drives the lanes; an override on ANY of the group's
    // rows sticks (override-first).
    const override = v.override ?? prev?.override ?? null;
    if (!prev || v.views > prev.views) {
      group.bestByUnified.set(key, {
        views: v.views,
        lanes: v.lanes,
        dealKey: v.dealKey,
        cpmMode: v.cpmMode,
        override,
      });
    } else if (override !== null && prev.override === null) {
      group.bestByUnified.set(key, { ...prev, override });
    }
  } else {
    // Each standalone target is its own video; key on a monotonic marker so
    // distinct standalone posts each count once (excluded ones still count).
    group.videoKeys.add(`standalone::${group.videoKeys.size}`);
    if (v.excluded) return; // excluded → no pay
    addToDeal(group.deals, v.dealKey, v.cpmMode, v.lanes, v.override);
    group.standaloneViews += v.views;
  }
}

/**
 * Summed de-duped earnings for a group: fold the per-UnifiedVideo best rows
 * into the standalone deal sums, then compose each deal's lanes ONCE
 * (cpmMode REPLACE = max of the lane SUMS, never per video — Bugbot,
 * PR #341) and add the deal's overrides.
 */
function groupEarnings(group: GroupAccumulator): number {
  // Clone (immutability): groupEarnings must not mutate the accumulator.
  const deals = new Map<string, DealLanes>();
  for (const [k, d] of group.deals) deals.set(k, { ...d });
  for (const best of group.bestByUnified.values()) {
    addToDeal(deals, best.dealKey, best.cpmMode, best.lanes, best.override);
  }
  let total = 0;
  for (const deal of deals.values()) total += composeDeal(deal);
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
  /**
   * Optional BRAND scope. When set, attribution is restricted to this brand's
   * own campaigns (`ScheduledPost.campaign.brandId === scopeBrandId`) so the
   * performance / creators-per-campaign / brand-breakdown / leaderboard rows
   * reflect ONLY this brand — a shared creator's other-brand campaigns never
   * leak. Omit for the community dashboard, which still groups by member
   * `userId` across ALL their campaigns (the "layer above brands" model).
   */
  scopeBrandId?: string,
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
  // and the campaign's name + brand identity. COMMUNITY: no campaignId FILTER —
  // groups by member userId across ALL their campaigns (BUG A guard). BRAND:
  // additionally pin `campaign.brandId` so only this brand's campaigns count.
  const posts = await prisma.scheduledPost.findMany({
    where: {
      userId: { in: [...memberIds] },
      status: "PUBLISHED",
      campaignId: { not: null },
      ...(scopeBrandId ? { campaign: { brandId: scopeBrandId } } : {}),
    },
    select: {
      userId: true,
      campaign: {
        select: {
          name: true,
          brandId: true,
          brand: { select: { brandName: true, name: true } },
          // CURRENT pay rate (not a per-post snapshot) — same basis as
          // aggregateMemberEarnings so the leader sees one reconciled number.
          paymentPerVideo: true,
          basePayMinViews: true,
          viewBonuses: true,
          viewBonusMode: true,
          cpmRate: true,
          cpmViewUnit: true,
          cpmCapViews: true,
          cpmTiers: true,
          cpmMode: true,
          cpmMinViews: true,
        },
      },
      targets: {
        where: { status: "PUBLISHED" },
        select: {
          platformPost: {
            select: {
              viewCount: true,
              manualEarningsOverride: true,
              excludeFromEarnings: true,
              markedIrrelevantAt: true,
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

    // The campaign's CURRENT pay rate drives every attributed target's base/
    // bonus pay — no per-post snapshot. A campaign with no rate set pays $0.
    const config: CampaignConfig = {
      paymentPerVideo: toNum(post.campaign?.paymentPerVideo ?? null),
      basePayMinViews: post.campaign?.basePayMinViews ?? 0,
      viewBonuses: parseViewBonuses(post.campaign?.viewBonuses),
      viewBonusMode: post.campaign?.viewBonusMode ?? "REPLACE",
      cpmRate: toNumOrNull(post.campaign?.cpmRate ?? null),
      cpmViewUnit: post.campaign?.cpmViewUnit ?? 1000,
      cpmCapViews: post.campaign?.cpmCapViews ?? null,
      cpmTiers: (post.campaign?.cpmTiers as CpmTier[] | null) ?? [],
      cpmMode: post.campaign?.cpmMode ?? "ADD",
      cpmMinViews: post.campaign?.cpmMinViews ?? null,
    };

    const campaignGroup = byCampaign.get(campaignName) ?? newGroup();
    const brandGroup = brandLabel
      ? (byBrand.get(brandLabel) ?? newGroup())
      : null;

    for (const t of post.targets) {
      const pp = t.platformPost;
      if (!pp) continue;
      const irrelevant = pp.markedIrrelevantAt != null;
      // BRAND lens: a marked-irrelevant post vanishes from EVERY stat
      // (views/videos/earnings). COMMUNITY keeps its reach but pays $0
      // (composed into `excluded` below) — a brand never pays a disowned video.
      if (scopeBrandId && irrelevant) continue;
      const views = pp.viewCount ?? 0;
      const lanes = payLanesForVideo(views, config);
      const override =
        pp.manualEarningsOverride == null
          ? null
          : toNum(pp.manualEarningsOverride);
      const video: AttributedVideo = {
        userId: post.userId,
        views,
        lanes,
        // One deal = one member on one campaign config. Campaign groups hold
        // a single campaign; brand groups span campaigns, so the campaign
        // name rides in the key to keep configs from cross-composing.
        dealKey: `${post.userId}::${campaignName}`,
        cpmMode: config.cpmMode ?? "ADD",
        override,
        unifiedVideoId: pp.unifiedVideoLink?.unifiedVideoId ?? null,
        excluded: (pp.excludeFromEarnings ?? false) || irrelevant,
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
