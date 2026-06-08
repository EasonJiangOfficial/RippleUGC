/**
 * Shared pay-rate resolution + aggregate-bonus math.
 *
 * Both the pay-cycle calc (lib/pay-cycle-service.ts) and the brand-facing
 * per-creator earnings breakdown (app/api/brand/creators/[id]/videos) MUST
 * compute a creator's pay the SAME way, or the breakdown the brand sees
 * disagrees with what the pay cycle actually pays.
 *
 * The canonical model (do NOT diverge from it):
 *   - A video is paid ONCE, on its best (most-viewed) platform.
 *   - Base pay is per-video, gated by that video's min-views threshold.
 *   - excludeFromEarnings → the whole video earns $0 and its views do NOT
 *     count toward the bonus aggregate.
 *   - manualEarningsOverride wins for that video (no base/bonus on it) but its
 *     views STILL count toward the aggregate.
 *   - The bonus is ONE tier applied against the creator's AGGREGATE
 *     non-excluded best-platform views for the whole period — never per-video.
 *   - The bonus-tier TABLE is snapshotted deterministically from the
 *     chronologically-latest non-excluded video (the "latest deal").
 *   - REPLACE mode: totalPay = max(baseSum, aggregateBonus) + overrideSum.
 *     STACK  mode: totalPay = baseSum + aggregateBonus + overrideSum.
 *
 * Money stays in Prisma.Decimal end-to-end (no float drift); callers collapse
 * to plain numbers at the API boundary with lib/money toNum.
 */
import { Prisma } from "@prisma/client";
import { toNum } from "@/lib/money";

export interface ViewBonus {
  views: number;
  bonus: number;
}

export interface ResolvedRate {
  paymentPerVideo: number;
  basePayMinViews: number;
  viewBonuses: ViewBonus[];
  viewBonusMode: string;
}

/** The campaign's CURRENT rate, used when a row carries no snapshot. */
export interface FallbackRate {
  paymentPerVideo: number;
  basePayMinViews: number;
  viewBonuses: ViewBonus[];
  viewBonusMode: string;
}

/** The snapshot columns a PlatformPost row carries from sync time. */
export interface RateSnapshotRow {
  paymentPerVideoSnapshot: Prisma.Decimal | null;
  basePayMinViewsSnapshot: number;
  viewBonusesSnapshot: Prisma.JsonValue | null;
  viewBonusModeSnapshot: string;
}

/**
 * Resolve the pay rate for a single platform-post row from its snapshot,
 * falling back to the campaign's current rate when the row has no snapshot
 * (legacy posts) or is missing. Each row keeps the rate active when it synced,
 * so a mid-cycle rate change applies only to posts after it.
 */
export function resolveRowRate(
  row: RateSnapshotRow | undefined,
  fallback: FallbackRate,
): ResolvedRate {
  if (row) {
    const bonuses = (row.viewBonusesSnapshot as ViewBonus[] | null) ?? null;
    const hasSnapshot =
      row.paymentPerVideoSnapshot !== null ||
      (bonuses !== null && bonuses.length > 0);
    if (hasSnapshot) {
      return {
        // Decimal snapshot column → plain number for this single rate.
        paymentPerVideo: toNum(row.paymentPerVideoSnapshot),
        basePayMinViews: row.basePayMinViewsSnapshot,
        viewBonuses: bonuses ?? [],
        viewBonusMode: row.viewBonusModeSnapshot,
      };
    }
  }
  return {
    paymentPerVideo: fallback.paymentPerVideo,
    basePayMinViews: fallback.basePayMinViews,
    viewBonuses: fallback.viewBonuses,
    viewBonusMode: fallback.viewBonusMode,
  };
}

/**
 * One video group reduced to the fields the aggregate math needs. The caller
 * has already collapsed a cross-platform group to its best (most-viewed)
 * platform.
 */
export interface AggregateVideoInput {
  /** Best (most-viewed) platform's views for this video. */
  bestViews: number;
  /** Resolved rate for the best platform row. */
  rate: ResolvedRate;
  /** Manual per-video override, if any (override wins for this video). */
  override: Prisma.Decimal | null;
  /** True when ANY platform row of the group is excludeFromEarnings. */
  excluded: boolean;
  /**
   * Posting time of the best row (null for legacy rows without a snapshot).
   * Used only to pick the bonus-tier table deterministically (latest deal).
   */
  postedAt: Date | null;
}

export interface AggregatePayResult {
  /** Count of non-excluded videos. */
  videoCount: number;
  /** Count of non-excluded, non-override videos that cleared min-views. */
  qualifiedVideoCount: number;
  /** Sum of best-platform views across non-excluded videos. */
  totalViews: number;
  /** Sum of per-video base pay (cleared-gate videos only). */
  basePaySum: Prisma.Decimal;
  /** Sum of manual overrides. */
  overrideSum: Prisma.Decimal;
  /** The ONE aggregate bonus matched on totalViews. */
  bonusPay: Prisma.Decimal;
  /**
   * basePay reported to clients = basePaySum + overrideSum (override pay rides
   * on the base line, matching PayCycleEntry.basePay).
   */
  basePay: Prisma.Decimal;
  /** REPLACE→max(baseSum,bonus)+overrideSum; STACK→baseSum+bonus+overrideSum. */
  totalPay: Prisma.Decimal;
  /** The deterministically-chosen bonus-tier table for the period. */
  bonusTiers: ViewBonus[];
  /** The bonus mode of the chosen tier table ("REPLACE" | "STACK"). */
  bonusMode: string;
}

/**
 * Apply the canonical pay model to a creator's set of video groups. This is the
 * single source of truth shared by the pay-cycle calc and the brand breakdown
 * so the two can never disagree.
 */
export function computeAggregatePay(
  videos: AggregateVideoInput[],
): AggregatePayResult {
  let videoCount = 0;
  let qualifiedVideoCount = 0;
  let totalViews = 0;
  let overrideSum = new Prisma.Decimal(0);
  let basePaySum = new Prisma.Decimal(0);

  // The cycle's bonus-tier table is snapshotted DETERMINISTICALLY from the
  // chronologically-latest non-excluded video (the "latest deal"). Rows with a
  // null postedAt (legacy, no snapshot) only win when nothing dated has been
  // seen, so any dated deal deterministically beats them.
  let bonusTiers: ViewBonus[] = [];
  let bonusMode = "REPLACE";
  let bonusTierAt: Date | null = null;
  let bonusTierSeen = false;

  for (const video of videos) {
    // An excluded video is paid $0 and its views do NOT count toward the bonus
    // aggregate. Skip it entirely — no count, no views, no pay, no tier vote.
    if (video.excluded) continue;

    videoCount += 1;
    totalViews += video.bestViews;

    const at = video.postedAt;
    const isLater =
      !bonusTierSeen ||
      (at !== null &&
        (bonusTierAt === null || at.getTime() > bonusTierAt.getTime()));
    if (isLater) {
      bonusTiers = video.rate.viewBonuses;
      bonusMode = video.rate.viewBonusMode;
      bonusTierAt = at;
      bonusTierSeen = true;
    }

    // A manual override sets this video's pay; its views still aggregate.
    if (video.override !== null) {
      overrideSum = overrideSum.plus(video.override);
      continue;
    }

    if (video.bestViews >= video.rate.basePayMinViews) {
      qualifiedVideoCount += 1;
      basePaySum = basePaySum.plus(video.rate.paymentPerVideo);
    }
  }

  // ONE aggregate bonus matched on the summed best-platform views.
  let bonusPay = new Prisma.Decimal(0);
  const sortedBonuses = [...bonusTiers].sort((a, b) => b.views - a.views);
  for (const tier of sortedBonuses) {
    if (totalViews >= tier.views) {
      bonusPay = new Prisma.Decimal(tier.bonus);
      break;
    }
  }

  const calcTotalPay =
    bonusMode === "REPLACE"
      ? Prisma.Decimal.max(basePaySum, bonusPay)
      : basePaySum.plus(bonusPay);

  return {
    videoCount,
    qualifiedVideoCount,
    totalViews,
    basePaySum,
    overrideSum,
    bonusPay,
    basePay: basePaySum.plus(overrideSum),
    totalPay: calcTotalPay.plus(overrideSum),
    bonusTiers,
    bonusMode,
  };
}
