/**
 * Per-post revenue resolution + campaign-aggregate alignment for
 * GET /api/posts/[id]. Extracted out of `app/api/posts/[id]/route.ts` — a
 * `route.ts` may only export HTTP verb handlers + segment config (Next's
 * generated `.next/dev/types` type-guard enforces this; see
 * `app/__tests__/page-module-export-surface.test.ts`) — so these live here
 * and are imported back into the route (`computePayout`/
 * `alignWithCampaignAggregate`, both private to the route, call `resolveRate`
 * / `alignRevenueWithAggregate` respectively) and
 * `__tests__/api/posts-id-route.test.ts`,
 * `lib/__tests__/pay-tier-evaluation-display.test.ts`, and
 * `lib/__tests__/pay-view-aggregation.test.ts`.
 */
import { Prisma } from "@prisma/client";
import { toNum, toNumOrNull, roundCents } from "@/lib/money";
import {
  isCombinedTierMode,
  sanitizeCpmTiers,
  type CpmTier,
} from "@/lib/pay-cpm";
import {
  computeAggregatePay,
  cpmPayForRate,
  resolveRowRate,
  resolveViewAggregationMode,
  groupPayViews,
  type AggregateVideoInput,
  type FallbackRate,
  type RateSnapshotRow,
} from "@/lib/pay-aggregate";

export interface ViewBonus {
  readonly views: number;
  readonly bonus: number;
}

export interface PostPaySnapshot {
  // Decimal money columns (audit P1-8) — converted to plain numbers below.
  readonly paymentPerVideoSnapshot: Prisma.Decimal | null;
  readonly basePayMinViewsSnapshot: number;
  readonly viewBonusesSnapshot: unknown;
  readonly viewBonusModeSnapshot: string;
  readonly cpmRateSnapshot: Prisma.Decimal | null;
  readonly cpmViewUnitSnapshot: number;
  readonly cpmCapViewsSnapshot: number | null;
  readonly cpmTiersSnapshot: unknown;
  readonly cpmModeSnapshot: string;
  readonly cpmMinViewsSnapshot: number | null;
  readonly manualEarningsOverride: Prisma.Decimal | null;
}

export interface CampaignPayFallback {
  readonly paymentPerVideo: Prisma.Decimal | null;
  readonly basePayMinViews: number;
  readonly viewBonuses: unknown;
  readonly viewBonusMode: string;
  readonly cpmRate: Prisma.Decimal | null;
  readonly cpmViewUnit: number;
  readonly cpmCapViews: number | null;
  readonly cpmTiers: unknown;
  readonly cpmMode: string;
  readonly cpmMinViews: number | null;
  readonly tierEvaluationMode: string;
  /** Stack 2: HIGHEST (default) | COMBINED cross-platform view aggregation. */
  readonly viewAggregationMode?: string | null;
}

export interface ResolvedPostRate {
  paymentPerVideo: number | null;
  basePayMinViews: number;
  viewBonuses: ViewBonus[] | null;
  viewBonusMode: string;
  cpmRate: number | null;
  cpmViewUnit: number;
  cpmCapViews: number | null;
  cpmTiers: CpmTier[];
  cpmMode: string;
  cpmMinViews: number | null;
}

/**
 * Pick the rate to use for revenue calc — prefer the per-post snapshot
 * (locked in at sync time) and fall back to the campaign's current values
 * for legacy posts that have no snapshot recorded. "Has a snapshot" = ANY
 * pay component captured (base pay, bonuses, OR CPM).
 *
 * Exported for unit tests only (see __tests__/api/posts-id-route.test.ts) —
 * mirrors the buildConsistencyResponse precedent in
 * app/api/dashboard/posting-consistency/route.ts.
 */
export function resolveRate(
  snapshots: readonly PostPaySnapshot[],
  campaign: CampaignPayFallback | null
): ResolvedPostRate {
  // Prefer the first post that has a real snapshot. Decimal money columns
  // are converted to plain numbers here at the boundary (audit P1-8).
  for (const s of snapshots) {
    const bonuses = (s.viewBonusesSnapshot as ViewBonus[] | null) ?? null;
    const cpmTiers = (s.cpmTiersSnapshot as CpmTier[] | null) ?? null;
    // `?? null` everywhere — INCLUDING the base-pay column: row shapes
    // minted before the CPM columns (or a narrower select) read missing
    // columns as undefined, and undefined must mean "no snapshot", never
    // "has a snapshot". Without the base-pay guard an undefined
    // paymentPerVideoSnapshot passed `!== null` and registered as a $0-base
    // snapshot (adversarial review finding 3, PR #280 — mirrors
    // lib/pay-aggregate.ts resolveRowRate).
    const cpmRateSnap = s.cpmRateSnapshot ?? null;
    const paySnap = s.paymentPerVideoSnapshot ?? null;
    if (
      paySnap !== null ||
      bonuses !== null ||
      cpmRateSnap !== null ||
      cpmTiers !== null
    ) {
      return {
        paymentPerVideo: toNumOrNull(paySnap),
        basePayMinViews: s.basePayMinViewsSnapshot,
        viewBonuses: bonuses,
        viewBonusMode: s.viewBonusModeSnapshot,
        cpmRate: toNumOrNull(cpmRateSnap),
        cpmViewUnit: s.cpmViewUnitSnapshot ?? 1000,
        cpmCapViews: s.cpmCapViewsSnapshot ?? null,
        cpmTiers: cpmTiers ?? [],
        cpmMode: s.cpmModeSnapshot ?? "ADD",
        cpmMinViews: s.cpmMinViewsSnapshot ?? null,
      };
    }
  }

  if (!campaign) {
    return {
      paymentPerVideo: null,
      basePayMinViews: 0,
      viewBonuses: null,
      viewBonusMode: "REPLACE",
      cpmRate: null,
      cpmViewUnit: 1000,
      cpmCapViews: null,
      cpmTiers: [],
      cpmMode: "ADD",
      cpmMinViews: null,
    };
  }
  return {
    paymentPerVideo: toNumOrNull(campaign.paymentPerVideo),
    basePayMinViews: campaign.basePayMinViews,
    viewBonuses: (campaign.viewBonuses as ViewBonus[] | null) ?? null,
    viewBonusMode: campaign.viewBonusMode,
    cpmRate: toNumOrNull(campaign.cpmRate ?? null),
    cpmViewUnit: campaign.cpmViewUnit ?? 1000,
    cpmCapViews: campaign.cpmCapViews ?? null,
    cpmTiers: (campaign.cpmTiers as CpmTier[] | null) ?? [],
    cpmMode: campaign.cpmMode ?? "ADD",
    cpmMinViews: campaign.cpmMinViews ?? null,
  };
}

/**
 * The shape `computePayout` (private to app/api/posts/[id]/route.ts) returns.
 * Named here (rather than a route-local `ReturnType<typeof computePayout>`
 * alias) so `alignRevenueWithAggregate` below can reference it without
 * importing anything from the route module.
 */
export interface PayoutBreakdown {
  base: number;
  bonus: number;
  cpm: number;
  total: number;
  isManualOverride: boolean;
}

/** A campaign PlatformPost row as the marginal-revenue alignment selects it. */
export type CampaignPayRow = RateSnapshotRow & {
  id: string;
  viewCount: number | null;
  postedAt: Date | null;
  excludeFromEarnings: boolean;
  // "Mark Irrelevant" (brand lens) is a canonical exclusion everywhere else —
  // it must drop the video from the combined CPM set too. Optional: the
  // breakdown path (lib/video-earnings) pre-folds it into excludeFromEarnings
  // and omits this field (F6).
  markedIrrelevantAt?: Date | null;
  manualEarningsOverride: Prisma.Decimal | null;
  unifiedVideoLink: { unifiedVideoId: string } | null;
};

function fallbackRateFromCampaign(campaign: CampaignPayFallback): FallbackRate {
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

/**
 * Align a per-post payout with the CANONICAL campaign-level model
 * (lib/pay-aggregate computeAggregatePay): the view bonus pays ONCE per
 * campaign on SUMMED best-platform views — never per post.
 *
 * Attribution rule (proportional — per-post displays sum EXACTLY to the
 * canonical campaign total in every mode):
 *   - base + CPM are per-video in the canonical model → this post keeps its
 *     own gated base and CPM exactly.
 *   - the ONE campaign bonus distributes across non-excluded, non-override
 *     videos by best-platform view share (the bonus is matched on summed
 *     views, so views are the natural attribution key).
 *   - REPLACE where the bonus subsumes base pay (bonus > baseSum): the whole
 *     pool is the bonus — the post's total is its CPM + its view-share of
 *     the bonus, and the base line caps at what that leaves (canonical: the
 *     bonus replaced base pay).
 *   - lines ALWAYS sum to the displayed total; a single-video campaign
 *     reduces exactly to the canonical single-video numbers.
 *
 * Exported for unit tests only (same precedent as resolveRate above).
 */
export function alignRevenueWithAggregate<Row extends CampaignPayRow>(
  rows: readonly Row[],
  thisGroupRowIds: ReadonlySet<string>,
  campaign: CampaignPayFallback,
  perPost: PayoutBreakdown,
  options: {
    fallbackCampaignForRow?: (row: Row) => CampaignPayFallback | null | undefined;
  } = {},
): PayoutBreakdown {
  // The override IS the post's pay — campaign-independent.
  if (perPost.isManualOverride || rows.length === 0) return perPost;

  const fallbackForRow = (row: Row) =>
    fallbackRateFromCampaign(options.fallbackCampaignForRow?.(row) ?? campaign);

  // Collapse cross-platform copies: unified groups together, loners alone
  // (same grouping as lib/dashboard-earnings calcSnapshotDashboardEarnings).
  const groups = new Map<string, Row[]>();
  rows.forEach((row, i) => {
    const uvId = row.unifiedVideoLink?.unifiedVideoId;
    const key = uvId ? `u:${uvId}` : `s:${i}`;
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  });

  const all: AggregateVideoInput[] = [];
  let thisInput: AggregateVideoInput | null = null;
  for (const group of groups.values()) {
    // Equal-view ties break on the STABLE post id so `best` — and the dealKey
    // sourced from it — is deterministic across surfaces (F3).
    const best = group.reduce((a, b) => {
      const bv = b.viewCount ?? 0;
      const av = a.viewCount ?? 0;
      return bv > av || (bv === av && b.id > a.id) ? b : a;
    });
    // Stack 2: payable views — best-platform max under HIGHEST
    // (byte-identical), the group's platform SUM under COMBINED. Mode
    // resolves from the SAME campaign chain as the rate fallback.
    const payViews = groupPayViews(
      group.map((r) => r.viewCount ?? 0),
      resolveViewAggregationMode(
        options.fallbackCampaignForRow?.(best) ?? campaign,
      ),
    );
    const input: AggregateVideoInput = {
      bestViews: payViews,
      rate: resolveRowRate(best, fallbackForRow(best)),
      dealKey: best.id,
      override:
        group.find((r) => r.manualEarningsOverride !== null)
          ?.manualEarningsOverride ?? null,
      // "Mark Irrelevant" composes with excludeFromEarnings — either flag drops
      // the video from the combined CPM set (matches the canonical set used by
      // finances / pay-cycle / the breakdown). F6.
      excluded: group.some(
        (r) => r.excludeFromEarnings || r.markedIrrelevantAt != null,
      ),
      postedAt: best.postedAt ?? null,
    };
    all.push(input);
    if (group.some((r) => thisGroupRowIds.has(r.id))) thisInput = input;
  }
  // The post's rows aren't in the campaign-wide set (e.g. not yet synced) —
  // nothing to attribute against; the per-post numbers stand.
  if (!thisInput) return perPost;
  // Excluded videos pay $0 (and don't feed the aggregate).
  if (thisInput.excluded) {
    return { base: 0, bonus: 0, cpm: 0, total: 0, isManualOverride: false };
  }
  if (thisInput.override !== null) return perPost;

  const agg = computeAggregatePay(all);

  // This post's own per-video components under the lib-resolved rate.
  const ownBase =
    thisInput.bestViews >= thisInput.rate.basePayMinViews
      ? new Prisma.Decimal(thisInput.rate.paymentPerVideo)
      : new Prisma.Decimal(0);
  const ownCpm = cpmPayForRate(thisInput.bestViews, thisInput.rate);

  // View share over the videos that actually compete for the bonus pool.
  const sharers = all.filter((v) => !v.excluded && v.override === null);
  const sharedViews = sharers.reduce((sum, v) => sum + v.bestViews, 0);
  const share =
    sharedViews > 0
      ? thisInput.bestViews / sharedViews
      : 1 / Math.max(1, sharers.length);

  // CPM tier-evaluation mode: under a COMBINED mode the CPM lane is priced on
  // the creator's CUMULATIVE views (agg.cpmPay), so this post's CPM DISPLAY is
  // its view-proportional SHARE of that total — never its own per-video CPM
  // (which would not sum to the combined total across posts). PER_VIDEO keeps
  // today's behavior: own per-video CPM. (Standalone per-post attribution can
  // drift ±1¢ across posts; the persisted breakdown in lib/video-earnings.ts
  // re-attributes with an exact largest-remainder split.)
  const cpmForRow = isCombinedTierMode(agg.tierEvaluationMode)
    ? agg.cpmPay.times(share)
    : ownCpm;

  // cpmMode REPLACE composition (canonical: max(bonusLane, cpmSum)):
  //   - CPM lane wins → every video's display IS its CPM share (the shares sum
  //     to the canonical cpmSum; base/bonus are subsumed).
  //   - bonus lane wins → the CPM lane contributes nothing; the base/bonus
  //     attribution below runs with a zero CPM line.
  // cpmMode ADD keeps today's behavior: CPM rides on top.
  const bonusLane =
    agg.bonusMode === "REPLACE"
      ? Prisma.Decimal.max(agg.basePaySum, agg.bonusPay)
      : agg.basePaySum.plus(agg.bonusPay);
  if (agg.cpmMode === "REPLACE" && agg.cpmPay.gt(bonusLane)) {
    const cpmTotal = Math.max(0, roundCents(toNum(cpmForRow)));
    return {
      base: 0,
      bonus: 0,
      cpm: cpmTotal,
      total: cpmTotal,
      isManualOverride: false,
    };
  }
  const cpmContrib =
    agg.cpmMode === "REPLACE" ? new Prisma.Decimal(0) : cpmForRow;

  const replaceDominated =
    agg.bonusMode === "REPLACE" && agg.bonusPay.gt(agg.basePaySum);
  const totalDec = replaceDominated
    ? agg.bonusPay.times(share).plus(cpmContrib)
    : agg.bonusMode === "REPLACE"
      ? ownBase.plus(cpmContrib)
      : ownBase.plus(cpmContrib).plus(agg.bonusPay.times(share));

  const total = Math.max(0, roundCents(toNum(totalDec)));
  const cpm = Math.min(roundCents(toNum(cpmContrib)), total);
  const base = Math.min(
    roundCents(toNum(ownBase)),
    Math.max(0, roundCents(total - cpm)),
  );
  const bonus = Math.max(0, roundCents(total - base - cpm));
  return { base, bonus, cpm, total, isManualOverride: false };
}
