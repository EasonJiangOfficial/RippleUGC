/**
 * Shared per-video earnings breakdown — the SINGLE place that turns one
 * campaign's PlatformPost rows into the canonical "video ledger" payload:
 * one row per cross-platform video group with per-video display money plus
 * the creator-level total.
 *
 * Consumed by BOTH lenses of the same numbers:
 *  - GET /api/brand/creators/[id]/videos      (brand: one creator in MY program)
 *  - GET /api/campaigns/[id]/videos/earnings  (creator: my own money on this campaign)
 *
 * The routes own auth + the Prisma scope (whose posts are in the picture);
 * this module owns the math, all of it DELEGATED to the canonical helpers:
 *  - lib/pay-aggregate computeAggregatePay — the ONE creator-level total the
 *    pay cycle actually pays (single aggregate view bonus, never per-video).
 *  - alignRevenueWithAggregate (app/api/posts/[id]/route.ts) — the shared
 *    proportional per-video attribution of that one bonus, so per-row display
 *    amounts reconcile with the total. NEVER re-implement either.
 *
 * Pay semantics (mirrors lib/pay-cycle-service.ts):
 *  - Rows linked under one unifiedVideoId collapse into ONE video, paid on
 *    its best (most-viewed) platform; unmatched posts stand alone.
 *  - Each row's pay rate comes from its sync-time SNAPSHOT; the campaign's
 *    CURRENT rate is only the fallback for legacy rows (resolveRowRate).
 *  - manualEarningsOverride wins; excludeFromEarnings and markedIrrelevantAt
 *    both pay $0 and drop the video's views from the bonus aggregate, but the
 *    row stays in the payload (the UIs render it dimmed with an Undo).
 */
import { Prisma } from "@prisma/client";
import { toNum, toNumOrNull, roundCents } from "@/lib/money";
import {
  resolveRowRate,
  computeAggregatePay,
  cpmPayForRate,
  resolveViewAggregationMode,
  groupPayViews,
  type ViewBonus,
  type FallbackRate,
  type AggregateVideoInput,
  type RateSnapshotRow,
} from "@/lib/pay-aggregate";
import {
  distributeCombinedCpm,
  isCombinedTierMode,
  sanitizeCpmTiers,
  type CpmTier,
} from "@/lib/pay-cpm";
import { pickPreferredOverrideRow } from "@/lib/override-source";
// THE shared connected-component video identity (§3 / CP-B). Both this ledger
// and the pay cycle group posts into videos through this ONE module so the
// creator-facing owed number and the close can never key a video differently.
import { groupByVideoIdentity } from "@/lib/video-identity";
// The canonical per-post attribution helper — distributes the ONE aggregate
// view bonus across videos by best-platform view share so per-video display
// amounts reconcile with the canonical total (same cross-route import
// precedent as paypal/oauth/callback ← start). NEVER re-implement this math.
import { alignRevenueWithAggregate } from "@/app/api/posts/[id]/route";

/** The campaign pay-rate columns the breakdown needs (current-rate fallback). */
export interface VideoEarningsCampaign {
  paymentPerVideo: Prisma.Decimal | null;
  basePayMinViews: number;
  viewBonuses: Prisma.JsonValue | null;
  viewBonusMode: string;
  cpmRate?: Prisma.Decimal | null;
  cpmViewUnit?: number | null;
  cpmCapViews?: number | null;
  cpmTiers?: Prisma.JsonValue | null;
  cpmMode?: string | null;
  cpmMinViews?: number | null;
  tierEvaluationMode?: string | null;
  /** Stack 2: HIGHEST (default) | COMBINED cross-platform view aggregation. */
  viewAggregationMode?: string | null;
  /** Stack 2: per-creator-per-cycle retainer config (pay-cycle consumers). */
  retainerEnabled?: boolean | null;
  retainerAmount?: Prisma.Decimal | number | null;
  /**
   * One-time flat rate config (pay-cycle consumers). Like the retainer this is
   * NOT video pay — `buildVideoEarningsBreakdown` ignores it entirely; only
   * lib/pay-cycle-service.ts reads it, and only from the CYCLE's campaign.
   */
  flatRateEnabled?: boolean | null;
  flatRateAmount?: Prisma.Decimal | number | null;
}

/** A PlatformPost row exactly as the consuming routes select it. */
export interface VideoEarningsPostRow extends RateSnapshotRow {
  id: string;
  platform: string;
  viewCount: number;
  mediaUrl: string | null;
  postedAt: Date;
  excludeFromEarnings: boolean;
  markedIrrelevantAt: Date | null;
  manualEarningsOverride: Prisma.Decimal | null;
  // Override attribution (set/cleared in lockstep with manualEarningsOverride).
  // OPTIONAL on the INPUT row so non-display consumers (e.g. lib/pay-cycle-
  // service) needn't select these columns; the two creator/brand earnings
  // routes DO select them, so the OUTPUT (VideoBreakdownRow) always carries the
  // attribution. null/absent on legacy rows. See PlatformPost.overrideSource.
  overrideSource?: string | null;
  overrideOriginalCents?: number | null;
  overrideReason?: string | null;
  unifiedVideoLink: { unifiedVideoId: string } | null;
  // Scheduled-post identity edge (§3 / CP-B): PostTarget.scheduledPostId reached
  // via PlatformPost.scheduledPostTargetId. OPTIONAL — when a caller does not
  // select it (the two earnings routes today), grouping falls back to
  // unifiedVideoId-only edges, i.e. BYTE-IDENTICAL to the pre-CP-B keying. When
  // supplied, posts published together through one scheduled post collapse into
  // ONE video even before the async matcher assigns a unifiedVideoId.
  scheduledPostId?: string | null;
}

export interface VideoBreakdownRow {
  // For a cross-platform group this is the UnifiedVideo id; for a standalone
  // post it is the PlatformPost id. This is what the UI passes back to the
  // exclude / unmatch endpoints.
  earningId: string;
  unifiedVideoId: string | null;
  // The platform posts that make up this video (best-first by views).
  platforms: Array<{
    postId: string;
    platform: string;
    views: number;
    postedAt: string;
    thumbnail: string | null;
  }>;
  // Best (most-viewed) platform — drives the pay structure.
  bestPlatform: string;
  views: number; // best platform's views
  postedAt: string; // best platform's postedAt
  excluded: boolean;
  // "Mark Irrelevant" (brand-side lens): the video is disowned — $0 pay AND
  // dropped from every brand statistic. The row STAYS in this breakdown
  // (visibly muted, with an Undo affordance on the brand side) so the brand
  // can reverse it; it composes with `excluded` for the pay math below.
  markedIrrelevant: boolean;
  hasOverride: boolean;
  // Override attribution — populated ONLY when hasOverride is true (from the
  // group's override-carrying row). Drives the creator-facing "Adjusted by your
  // brand: $orig → $new" message. `overrideSource`: "SELF" (creator set it) |
  // "BRAND" (brand set it) | null (legacy pre-attribution override — falls back
  // to the bare "Custom" badge). `overrideOriginalCents`: the standard computed
  // own-pay the override replaced, in whole cents (only stamped on BRAND
  // overrides). `overrideReason`: optional brand note.
  overrideSource: string | null;
  overrideOriginalCents: number | null;
  overrideReason: string | null;
  // Whether this row's posts live on the campaign this breakdown is scoped
  // to. Rows built by buildVideoEarningsBreakdown are always true; the brand
  // lens APPENDS a member's personal-campaign posts as zero-pay DISPLAY rows
  // (buildOffCampaignDisplayRows) with onCampaign: false — visible, never
  // payable, never part of any total or the bonus aggregate.
  onCampaign: boolean;
  // Per-video base pay (the gated per-video rate, or the override amount when
  // this video has a manual override). The view bonus is NOT per-video — it is
  // a single aggregate line on the response (`bonus`), matching how
  // lib/pay-cycle-service.ts actually pays. `bonusPay` here is therefore always
  // 0 and is kept only for response-shape back-compat.
  basePay: number;
  bonusPay: number;
  // Per-video CPM earnings (this video's best-platform views through its
  // snapshotted CPM schedule). 0 when the deal has no CPM component or the
  // video is excluded / manually overridden.
  cpmPay: number;
  // This video's own contribution: the override amount, or gated base pay +
  // CPM. Does NOT include the shared aggregate bonus.
  totalPay: number;
  // This video's share of the ONE aggregate view bonus, attributed
  // proportionally by best-platform view share via the CANONICAL helper
  // (alignRevenueWithAggregate, app/api/posts/[id]/route.ts). 0 for
  // excluded / irrelevant / overridden videos.
  attributedBonus: number;
  // The canonical per-video DISPLAY amount: totalPay + attributedBonus
  // (override amount for overridden videos; $0 for excluded / irrelevant).
  // Per-video rows sum to totalEarnings up to cent rounding on the shares.
  attributedTotal: number;
}

export interface VideoEarningsBreakdown {
  videos: VideoBreakdownRow[];
  totalEarnings: number;
  // The ONE aggregate view bonus for this scope (matched on the creator's
  // summed non-excluded best-platform views), shown as its own line so the
  // breakdown reconciles to totalEarnings under both REPLACE and STACK.
  bonus: {
    amount: number;
    mode: string;
    // Sum of per-video base pay (+ overrides) the bonus is compared against.
    basePay: number;
    totalViews: number;
  };
  // The creator-level CPM total (sum of per-video CPM lines) so the UI can
  // reconcile: Σ video.totalPay + bonus = totalEarnings in both modes.
  cpm: { amount: number };
  rate: {
    paymentPerVideo: number;
    basePayMinViews: number;
    viewBonusMode: string;
    cpmRate: number | null;
    cpmViewUnit: number;
    cpmCapViews: number | null;
    cpmTiers: CpmTier[] | null;
    /** ADD (CPM on top of base pay) | REPLACE (better of the two lanes). */
    cpmMode: string;
    /** CPM starting floor. null/0 = counts from the first view. */
    cpmMinViews: number | null;
    /** PER_VIDEO | COMBINED_BRACKETED | COMBINED_FLAT — CPM tier evaluation. */
    tierEvaluationMode: string;
    currency: string;
  };
}

function fallbackRateFromCampaign(campaign: VideoEarningsCampaign): FallbackRate {
  return {
    paymentPerVideo: toNum(campaign.paymentPerVideo),
    basePayMinViews: campaign.basePayMinViews,
    viewBonuses: (campaign.viewBonuses as ViewBonus[] | null) ?? [],
    viewBonusMode: campaign.viewBonusMode,
    cpmRatePerUnit: toNumOrNull(campaign.cpmRate ?? null),
    cpmViewUnit: campaign.cpmViewUnit ?? 1000,
    cpmCapViews: campaign.cpmCapViews ?? null,
    cpmTiers: sanitizeCpmTiers((campaign.cpmTiers as CpmTier[] | null) ?? null),
    cpmMode: campaign.cpmMode ?? "ADD",
    cpmMinViews: campaign.cpmMinViews ?? null,
    tierEvaluationMode: campaign.tierEvaluationMode ?? "PER_VIDEO",
  };
}

function attributionFallbackFromCampaign(campaign: VideoEarningsCampaign) {
  return {
    paymentPerVideo: campaign.paymentPerVideo,
    basePayMinViews: campaign.basePayMinViews,
    viewBonuses: campaign.viewBonuses,
    viewBonusMode: campaign.viewBonusMode,
    cpmRate: campaign.cpmRate ?? null,
    cpmViewUnit: campaign.cpmViewUnit ?? 1000,
    cpmCapViews: campaign.cpmCapViews ?? null,
    cpmTiers: campaign.cpmTiers ?? null,
    cpmMode: campaign.cpmMode ?? "ADD",
    cpmMinViews: campaign.cpmMinViews ?? null,
    tierEvaluationMode: campaign.tierEvaluationMode ?? "PER_VIDEO",
    // Stack 2: carried so alignRevenueWithAggregate resolves the SAME
    // cross-platform view-aggregation mode this breakdown applies.
    viewAggregationMode: campaign.viewAggregationMode ?? null,
  };
}

export interface VideoEarningsBreakdownOptions<Row extends VideoEarningsPostRow> {
  /**
   * Optional current-rate fallback per PlatformPost row. Snapshot columns still
   * win; this is only for legacy/snapshot-less rows when a brand lens spans
   * multiple creator-owned campaigns for the same brand.
   */
  fallbackCampaignForPost?: (post: Row) => VideoEarningsCampaign | null | undefined;
}

/**
 * Build the canonical per-video earnings payload for one campaign scope.
 * Pure — no I/O; the caller fetches `platformPosts` under its own authz lens.
 */
export function buildVideoEarningsBreakdown<Row extends VideoEarningsPostRow>(
  campaign: VideoEarningsCampaign,
  platformPosts: Row[],
  options: VideoEarningsBreakdownOptions<Row> = {},
): VideoEarningsBreakdown {
  // Default fallback rate config (current campaign rate) — used when a row carries no
  // pay-rate snapshot (legacy posts) or for bonus tiers. Per-creator
  // overrides apply at SNAPSHOT time (lib/sync/campaign-pay-snapshot.ts), so
  // rows synced after an override change already carry the resolved values.
  const fallbackRate = fallbackRateFromCampaign(campaign);
  const fallbackCampaignByPostId = new Map<string, VideoEarningsCampaign>();
  const attributionFallbackByPostId = new Map<
    string,
    ReturnType<typeof attributionFallbackFromCampaign>
  >();
  for (const post of platformPosts) {
    const fallbackCampaign = options.fallbackCampaignForPost?.(post) ?? campaign;
    fallbackCampaignByPostId.set(post.id, fallbackCampaign);
    attributionFallbackByPostId.set(
      post.id,
      attributionFallbackFromCampaign(fallbackCampaign),
    );
  }
  const fallbackRateForPost = (post: VideoEarningsPostRow) =>
    fallbackRateFromCampaign(fallbackCampaignByPostId.get(post.id) ?? campaign);

  // Inputs for the CANONICAL per-video attribution helper. Marked-irrelevant
  // rows are mapped to excluded (new objects — rows are never mutated): the
  // helper predates the irrelevant flag, and for pay both flags mean the same
  // thing — $0 and out of the bonus aggregate.
  const attributionRows = platformPosts.map((r) => ({
    id: r.id,
    viewCount: r.viewCount,
    postedAt: r.postedAt,
    excludeFromEarnings: r.excludeFromEarnings || r.markedIrrelevantAt != null,
    manualEarningsOverride: r.manualEarningsOverride,
    paymentPerVideoSnapshot: r.paymentPerVideoSnapshot,
    basePayMinViewsSnapshot: r.basePayMinViewsSnapshot,
    viewBonusesSnapshot: r.viewBonusesSnapshot,
    viewBonusModeSnapshot: r.viewBonusModeSnapshot,
    cpmRateSnapshot: r.cpmRateSnapshot,
    cpmViewUnitSnapshot: r.cpmViewUnitSnapshot,
    cpmCapViewsSnapshot: r.cpmCapViewsSnapshot,
    cpmTiersSnapshot: r.cpmTiersSnapshot,
    cpmModeSnapshot: r.cpmModeSnapshot,
    cpmMinViewsSnapshot: r.cpmMinViewsSnapshot,
    tierEvaluationModeSnapshot: r.tierEvaluationModeSnapshot,
    unifiedVideoLink: r.unifiedVideoLink,
  }));

  // The campaign's current rate in the helper's fallback shape (Decimal
  // columns stay Decimal; the helper converts at its own boundary).
  const attributionFallback = attributionFallbackFromCampaign(campaign);

  // Group rows into cross-platform videos through the SHARED connected-component
  // identity (§3 / CP-B). Edges: shared unifiedVideoId (the matcher) OR shared
  // scheduledPostId (published together). When no row carries a scheduledPostId
  // (the current earnings routes select none), this reduces to unifiedVideoId-
  // only components — the exact partition the old `u:<uvid> ?? s:<postId>` keying
  // produced, so the output is byte-identical. The component KEY string is
  // internal here (discarded below); earningId is still sourced from the group's
  // best row, unchanged.
  const groups = groupByVideoIdentity<Row>(platformPosts, (row) => ({
    id: row.id,
    unifiedVideoId: row.unifiedVideoLink?.unifiedVideoId || null,
    scheduledPostId: row.scheduledPostId || null,
    postedAt: row.postedAt,
  }));

  // Build the per-video breakdown rows AND the parallel AggregateVideoInput[]
  // that feeds the SHARED canonical pay helper. The breakdown shows each
  // video's OWN contribution (gated base pay, or the override amount); the
  // view bonus is a SINGLE aggregate line (computeAggregatePay), exactly how
  // lib/pay-cycle-service.ts actually pays. Previously the brand route applied
  // a bonus tier PER VIDEO then summed, so the breakdown disagreed with the
  // payout (Codex #221).
  const videos: VideoBreakdownRow[] = [];
  const aggregateInputs: AggregateVideoInput[] = [];
  // Parallel record per built row so a COMBINED tier mode can re-attribute the
  // CPM lane exactly AFTER the aggregate total is known (rows are patched
  // in-place by object reference, surviving the sort below).
  const built: Array<{
    row: VideoBreakdownRow;
    /** In the cumulative CPM walk (non-excluded, non-override)? */
    contributing: boolean;
    bestViews: number;
    basePayNum: number;
    /** align's returned CPM + total for this row (for the exact re-attribution swap). */
    alignCpm: number;
    alignTotal: number;
  }> = [];

  for (const [, rows] of groups) {
    // Best (most-viewed) platform row drives the pay structure. Equal-view ties
    // break on the STABLE post id so `best` (and the dealKey sourced from it) is
    // deterministic across surfaces (F3).
    const best = rows.reduce((a, b) =>
      b.viewCount > a.viewCount ||
      (b.viewCount === a.viewCount && b.id > a.id)
        ? b
        : a,
    );
    const rate = resolveRowRate(best, fallbackRateForPost(best));
    // Stack 2: the group's PAYABLE views — best-platform max under HIGHEST
    // (byte-identical to the historical rule), the platform SUM under
    // COMBINED. Mode resolves from the SAME campaign chain as the rate
    // fallback; the best row still supplies rate/override/dealKey/postedAt.
    const payViews = groupPayViews(
      rows.map((r) => r.viewCount),
      resolveViewAggregationMode(fallbackCampaignByPostId.get(best.id) ?? campaign),
    );
    const excluded = rows.some((r) => r.excludeFromEarnings);
    // "Mark Irrelevant" composes with excludeFromEarnings: either flag pays
    // the video $0 and drops its views from the bonus aggregate. Kept separate
    // in the response so the UI can render the two states distinctly.
    const markedIrrelevant = rows.some((r) => r.markedIrrelevantAt != null);
    const payExcluded = excluded || markedIrrelevant;
    // The group's override lives on ANY member row (the writers propagate it to
    // every row); pull attribution from that SAME row so who/orig/reason travel
    // with the amount.
    // BRAND-preferred + deterministic (shared resolver): a brand-set override on
    // ANY member outranks a SELF/legacy one, and among same-source overrides the
    // pick is stable regardless of row order — so this display path agrees with
    // finances and the pay cycle even for a legacy group with divergent rows.
    const overrideRow = pickPreferredOverrideRow(
      rows.filter((r) => r.manualEarningsOverride !== null),
    );
    const override = overrideRow?.manualEarningsOverride ?? null;

    aggregateInputs.push({
      bestViews: payViews,
      rate,
      override,
      excluded: payExcluded,
      postedAt: best.postedAt,
      dealKey: best.id,
    });

    // This video's OWN contribution (no aggregate bonus): the override amount,
    // or gated per-video base pay + per-video CPM. Excluded / irrelevant →
    // $0. Matches computeAggregatePay exactly (override wins → no base/CPM;
    // CPM is not gated by min-views).
    let basePay = new Prisma.Decimal(0);
    let cpmPay = new Prisma.Decimal(0);
    let videoTotal = new Prisma.Decimal(0);
    if (!payExcluded) {
      if (override !== null) {
        videoTotal = override;
      } else {
        if (payViews >= rate.basePayMinViews) {
          basePay = new Prisma.Decimal(rate.paymentPerVideo);
        }
        cpmPay = cpmPayForRate(payViews, rate);
        videoTotal = basePay.plus(cpmPay);
      }
    }

    // Canonical per-video DISPLAY amount: this video's own contribution plus
    // its proportional share of the ONE aggregate view bonus, via the SHARED
    // helper (never re-implemented here). Excluded / irrelevant videos are
    // short-circuited to $0 BEFORE the helper: its manual-override early
    // return runs ahead of its excluded check, so an overridden-but-disowned
    // video would otherwise leak its override amount back into the display.
    const attributed =
      payExcluded
        ? { base: 0, bonus: 0, cpm: 0, total: 0, isManualOverride: false }
        : alignRevenueWithAggregate(
            attributionRows,
            new Set(rows.map((r) => r.id)),
            attributionFallback,
            {
              base: roundCents(toNum(basePay)),
              bonus: 0,
              cpm: roundCents(toNum(cpmPay)),
              total: roundCents(toNum(videoTotal)),
              isManualOverride: override !== null,
            },
            {
              fallbackCampaignForRow: (row) =>
                attributionFallbackByPostId.get(row.id) ??
                attributionFallback,
            },
          );

    const uvid = best.unifiedVideoLink?.unifiedVideoId ?? null;
    const sortedRows = [...rows].sort((a, b) => b.viewCount - a.viewCount);

    const videoRow: VideoBreakdownRow = {
      earningId: uvid ?? best.id,
      unifiedVideoId: uvid,
      platforms: sortedRows.map((r) => ({
        postId: r.id,
        platform: r.platform,
        views: r.viewCount,
        postedAt: r.postedAt.toISOString(),
        thumbnail: r.mediaUrl ?? null,
      })),
      bestPlatform: best.platform,
      // The PAYABLE views (combined sum under COMBINED) — what the tier
      // matched and the base gate compared, so the display reconciles.
      views: payViews,
      postedAt: best.postedAt.toISOString(),
      excluded,
      markedIrrelevant,
      hasOverride: override !== null,
      overrideSource: override !== null ? overrideRow?.overrideSource ?? null : null,
      overrideOriginalCents:
        override !== null ? overrideRow?.overrideOriginalCents ?? null : null,
      overrideReason: override !== null ? overrideRow?.overrideReason ?? null : null,
      onCampaign: true,
      basePay: roundCents(toNum(basePay)),
      // The view bonus is aggregate, never per-video — see `bonus` below.
      bonusPay: 0,
      cpmPay: roundCents(toNum(cpmPay)),
      totalPay: roundCents(toNum(videoTotal)),
      attributedBonus: attributed.bonus,
      attributedTotal: attributed.total,
    };
    videos.push(videoRow);
    built.push({
      row: videoRow,
      contributing: !payExcluded && override === null,
      bestViews: payViews,
      basePayNum: roundCents(toNum(basePay)),
      alignCpm: attributed.cpm,
      alignTotal: attributed.total,
    });
  }

  // Newest video first.
  videos.sort(
    (a, b) => new Date(b.postedAt).getTime() - new Date(a.postedAt).getTime(),
  );

  // The canonical creator-level total — the SAME number the pay cycle pays.
  const agg = computeAggregatePay(aggregateInputs);

  // COMBINED tier modes price the CPM lane on the creator's CUMULATIVE views, so
  // the per-video CPM lines from the loop above (each priced on its OWN views)
  // do NOT sum to agg.cpmPay. Re-attribute the ONE combined total across the
  // contributing videos by best-platform view share, with an EXACT
  // largest-remainder cents split, so every displayed row reconciles:
  //   Σ row.cpmPay == cpm.amount   and   Σ row.totalPay + bonus == totalEarnings.
  // PER_VIDEO is untouched (guarded) → byte-identical to before.
  if (isCombinedTierMode(agg.tierEvaluationMode)) {
    const contributors = built.filter((b) => b.contributing);
    const alloc = distributeCombinedCpm(
      contributors.map((b) => b.bestViews),
      agg.cpmPay,
    );
    // The CPM lane flows into the creator total unless cpmMode REPLACE and the
    // bonus lane strictly wins (then CPM is a display line but subsumed).
    const bonusLane =
      agg.bonusMode === "REPLACE"
        ? Prisma.Decimal.max(agg.basePaySum, agg.bonusPay)
        : agg.basePaySum.plus(agg.bonusPay);
    const cpmParticipates =
      agg.cpmMode !== "REPLACE" || agg.cpmPay.gt(bonusLane);

    contributors.forEach((b, i) => {
      const scaled = roundCents(toNum(alloc[i]));
      b.row.cpmPay = scaled;
      // Own contribution mirrors PER_VIDEO (base + CPM) with the combined share.
      b.row.totalPay = roundCents(b.basePayNum + scaled);
      // Swap the per-row CPM align used for the exact combined share so the
      // attributed display reconciles to totalEarnings. When the CPM lane is
      // subsumed (REPLACE, bonus wins) align already carried $0 CPM — leave it.
      if (cpmParticipates) {
        b.row.attributedTotal = roundCents(
          b.alignTotal - b.alignCpm + scaled,
        );
      }
    });
  }

  return {
    videos,
    totalEarnings: roundCents(toNum(agg.totalPay)),
    bonus: {
      amount: roundCents(toNum(agg.bonusPay)),
      mode: agg.bonusMode,
      basePay: roundCents(toNum(agg.basePay)),
      totalViews: agg.totalViews,
    },
    cpm: { amount: roundCents(toNum(agg.cpmPay)) },
    rate: {
      paymentPerVideo: toNum(campaign.paymentPerVideo),
      basePayMinViews: campaign.basePayMinViews,
      viewBonusMode: campaign.viewBonusMode,
      cpmRate: toNumOrNull(campaign.cpmRate ?? null),
      cpmViewUnit: campaign.cpmViewUnit ?? 1000,
      cpmCapViews: campaign.cpmCapViews ?? null,
      cpmTiers: sanitizeCpmTiers((campaign.cpmTiers as CpmTier[] | null) ?? null),
      cpmMode: campaign.cpmMode ?? "ADD",
      cpmMinViews: campaign.cpmMinViews ?? null,
      tierEvaluationMode: agg.tierEvaluationMode,
      currency: "USD",
    },
  };
}

/** The narrow row shape computeStandardVideoOwnPayCents needs: the pay-rate
 *  snapshot columns plus the video's best-platform views and the two pay
 *  exclusion flags. */
export interface StandardPayRow extends RateSnapshotRow {
  viewCount: number;
  excludeFromEarnings: boolean;
  markedIrrelevantAt: Date | null;
}

/**
 * The STANDARD per-video own-contribution — gated base pay + CPM, with NO
 * manual override and NO aggregate view bonus — for ONE cross-platform video
 * group, in WHOLE CENTS.
 *
 * This is exactly the amount a BRAND override REPLACES, so it is what gets
 * stamped as PlatformPost.overrideOriginalCents at brand-override time and shown
 * to the creator as the "$orig" in "$orig → $new". It reuses the SAME canonical
 * rate primitives buildVideoEarningsBreakdown uses for a video's own
 * contribution (resolveRowRate + the `>= basePayMinViews` base-pay gate +
 * cpmPayForRate), so the captured number can never drift from the ledger.
 *
 * The aggregate view bonus is deliberately EXCLUDED — it is a creator-level line
 * attributed proportionally across videos, never a per-video standard, and an
 * override never displaces it (the video's views still feed the bonus
 * aggregate). Excluded / marked-irrelevant videos have a $0 standard
 * own-contribution, matching the breakdown. Returns 0 for an empty group.
 */
export function computeStandardVideoOwnPayCents(
  campaign: VideoEarningsCampaign,
  rows: StandardPayRow[],
): number {
  if (rows.length === 0) return 0;
  // Best (most-viewed) platform row drives the pay structure — same rule as the
  // breakdown.
  const best = rows.reduce((a, b) => (b.viewCount > a.viewCount ? b : a));
  const payExcluded = rows.some(
    (r) => r.excludeFromEarnings || r.markedIrrelevantAt != null,
  );
  if (payExcluded) return 0;
  const rate = resolveRowRate(best, fallbackRateFromCampaign(campaign));
  // Stack 2: payable views follow the campaign's aggregation mode — same
  // rule as the breakdown, so the captured override-original can't drift.
  const payViews = groupPayViews(
    rows.map((r) => r.viewCount),
    resolveViewAggregationMode(campaign),
  );
  let base = new Prisma.Decimal(0);
  if (payViews >= rate.basePayMinViews) {
    base = new Prisma.Decimal(rate.paymentPerVideo);
  }
  const cpm = cpmPayForRate(payViews, rate);
  // roundCents → dollars at the 2dp currency contract; ×100 → integer cents.
  return Math.round(roundCents(toNum(base.plus(cpm))) * 100);
}

/** The narrow PlatformPost shape the zero-pay display rows need — no pay
 *  snapshot columns, because NO pay math ever runs on these rows. */
export interface OffCampaignPostRow {
  id: string;
  platform: string;
  viewCount: number;
  mediaUrl: string | null;
  postedAt: Date;
  unifiedVideoLink: { unifiedVideoId: string } | null;
  // Scheduled-post identity edge (§3 / CP-B) — OPTIONAL, same contract as
  // VideoEarningsPostRow.scheduledPostId. Off-campaign rows never carry pay, so
  // this only affects which display rows collapse into one video.
  scheduledPostId?: string | null;
}

/**
 * Build zero-pay DISPLAY rows for posts that are VISIBLE to a lens but not on
 * its campaign (the brand creator-detail page showing a member's
 * personal-campaign content). Groups collapse by unifiedVideoId exactly like
 * the paid breakdown so a cross-platform personal video is still one row.
 *
 * Deliberately NO pay math here — these rows are $0 by definition (PAY stays
 * campaign-scoped) and are NEVER fed into computeAggregatePay or
 * alignRevenueWithAggregate, so they cannot touch totalEarnings, the bonus
 * aggregate, or cycle math. The brand verbs (match/unmatch/irrelevant/
 * override) do not apply off-campaign, so `excluded`/`markedIrrelevant`/
 * `hasOverride` are reported false regardless of the creator's own flags —
 * the consuming UI hides every control on onCampaign: false rows.
 */
export function buildOffCampaignDisplayRows(
  posts: OffCampaignPostRow[],
): VideoBreakdownRow[] {
  // Same shared connected-component grouping as the paid breakdown (§3 / CP-B).
  // byte-identical to the old `u:<uvid> ?? s:<postId>` keying when no
  // scheduledPostId is supplied (these display rows currently select none).
  const groups = groupByVideoIdentity<OffCampaignPostRow>(posts, (row) => ({
    id: row.id,
    unifiedVideoId: row.unifiedVideoLink?.unifiedVideoId || null,
    scheduledPostId: row.scheduledPostId || null,
    postedAt: row.postedAt,
  }));

  const rows: VideoBreakdownRow[] = [];
  for (const [, groupRows] of groups) {
    const best = groupRows.reduce((a, b) => (b.viewCount > a.viewCount ? b : a));
    const uvid = best.unifiedVideoLink?.unifiedVideoId ?? null;
    const sortedRows = [...groupRows].sort((a, b) => b.viewCount - a.viewCount);
    rows.push({
      earningId: uvid ?? best.id,
      unifiedVideoId: uvid,
      platforms: sortedRows.map((r) => ({
        postId: r.id,
        platform: r.platform,
        views: r.viewCount,
        postedAt: r.postedAt.toISOString(),
        thumbnail: r.mediaUrl ?? null,
      })),
      bestPlatform: best.platform,
      views: best.viewCount,
      postedAt: best.postedAt.toISOString(),
      excluded: false,
      markedIrrelevant: false,
      hasOverride: false,
      overrideSource: null,
      overrideOriginalCents: null,
      overrideReason: null,
      onCampaign: false,
      basePay: 0,
      bonusPay: 0,
      cpmPay: 0,
      totalPay: 0,
      attributedBonus: 0,
      attributedTotal: 0,
    });
  }

  // Newest first — same ordering contract as the paid rows.
  rows.sort(
    (a, b) => new Date(b.postedAt).getTime() - new Date(a.postedAt).getTime(),
  );
  return rows;
}
