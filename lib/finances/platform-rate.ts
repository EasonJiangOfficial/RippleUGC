/**
 * Ripple-wide average pay per video over the last 30 days: the LAST rate the
 * calendar's "Money Lost" estimate falls back to (computeMissedEarnings, level
 * 5), for a creator with no pay history and a deal with no pay terms.
 * DISPLAY ONLY: never feeds a total, a payout or the CSV.
 *
 * Per row, the same rule GET /api/finances uses for a row's totalEarned:
 * override, else gated base pay + per-video CPM. Excluded, irrelevant,
 * unpayable and unknown (no override, $0, no views) rows never count.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { toNumOrNull } from "@/lib/money";
import { hasCpmComponent } from "@/lib/pay-cpm";
import {
  cpmPayForRate,
  resolveRowRate,
  type FallbackRate,
  type RateSnapshotRow,
} from "@/lib/pay-aggregate";

const WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const TTL_MS = 60 * 60 * 1000;

/** A row without a rate snapshot pays nothing here (legacy rows only). */
const NO_FALLBACK: FallbackRate = {
  paymentPerVideo: 0,
  basePayMinViews: 0,
  viewBonuses: [],
  viewBonusMode: "STACK",
  cpmRatePerUnit: null,
  cpmViewUnit: 1000,
  cpmCapViews: null,
  cpmTiers: [],
  cpmMode: "ADD",
  cpmMinViews: null,
  tierEvaluationMode: "PER_VIDEO",
};

// ponytail: per-instance cache, one hour; cross-platform groups are counted per
// row. Move to Redis or a nightly rollup if this read ever shows up in traces.
let cached: { at: number; value: number | null } | null = null;

export async function getPlatformAvgPerVideo(
  now: Date = new Date(),
): Promise<number | null> {
  if (cached && now.getTime() - cached.at < TTL_MS) return cached.value;
  const posts = await prisma.platformPost.findMany({
    where: {
      postedAt: { gte: new Date(now.getTime() - WINDOW_MS), lte: now },
      mediaType: { in: ["VIDEO", "REELS", "REEL"] },
      excludeFromEarnings: false,
      markedIrrelevantAt: null,
      connectedAccount: { disconnectedAt: null, campaignId: { not: null } },
    },
    select: {
      viewCount: true,
      manualEarningsOverride: true,
      paymentPerVideoSnapshot: true,
      basePayMinViewsSnapshot: true,
      viewBonusesSnapshot: true,
      viewBonusModeSnapshot: true,
      cpmRateSnapshot: true,
      cpmViewUnitSnapshot: true,
      cpmCapViewsSnapshot: true,
      cpmTiersSnapshot: true,
      cpmModeSnapshot: true,
      cpmMinViewsSnapshot: true,
      tierEvaluationModeSnapshot: true,
    },
  });
  const value = averagePayPerVideo(posts);
  cached = { at: now.getTime(), value };
  return value;
}

type RateRow = RateSnapshotRow & {
  viewCount: number;
  manualEarningsOverride: Prisma.Decimal | number | null;
};

/** Pure: the mean per-row pay of the payable, known rows. null = none. */
export function averagePayPerVideo(rows: readonly RateRow[]): number | null {
  let sum = 0;
  let n = 0;
  for (const row of rows) {
    const override = toNumOrNull(row.manualEarningsOverride);
    const rate = resolveRowRate(row, NO_FALLBACK);
    let earned: number;
    if (override !== null) {
      earned = override;
    } else {
      const payable =
        rate.paymentPerVideo > 0 ||
        rate.viewBonuses.length > 0 ||
        hasCpmComponent({ ratePerUnit: rate.cpmRatePerUnit, tiers: rate.cpmTiers });
      if (!payable) continue;
      const views = row.viewCount ?? 0;
      const base = views >= rate.basePayMinViews ? rate.paymentPerVideo : 0;
      earned = base + cpmPayForRate(views, rate).toNumber();
      if (earned <= 0 && views <= 0) continue; // unknown reading
    }
    if (!Number.isFinite(earned)) continue;
    sum += earned;
    n += 1;
  }
  return n > 0 ? Math.round((sum / n) * 100) / 100 : null;
}

/** Test hook. */
export function resetPlatformAvgCache(): void {
  cached = null;
}
