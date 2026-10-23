/**
 * Per-video pay averages for the calendar's "Money Lost" estimate
 * (computeMissedEarnings). DISPLAY ONLY: never feeds a total, a payout or the
 * CSV.
 *
 * - getPlatformAvgPerVideo: Ripple-wide average over the last 30 days, the
 *   LAST rate the estimate falls back to (level 5).
 * - priorPayByDeal: one creator's per-deal pay sums BEFORE the calendar's
 *   loss window, so the all-time averages (levels 2 and 4) need no all-time
 *   earnings read.
 *
 * Both read narrow columns only. A clip is counted once: cross-rail copies
 * are dropped (dropCrossRailCopies) and a cross-platform UnifiedVideo group
 * counts as one video priced on its most-viewed row, like GET /api/finances.
 * Per row: override, else gated base pay + per-video CPM. Excluded,
 * irrelevant, unpayable and unknown (no override, $0, no views) rows never
 * count.
 * ponytail: rough estimate. COMBINED view aggregation, view bonuses and
 * aggregate tier evaluation are not modelled; use the route's full pipeline
 * if the estimate ever has to match pay exactly.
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
import { dropCrossRailCopies } from "@/lib/finances/cross-rail-dedupe";

const WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const TTL_MS = 60 * 60 * 1000;
/** Row cap for the Ripple-wide read (prod 2026-10-19: ~7.1k rows in 30 days). */
const PLATFORM_ROW_CAP = 20_000;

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

export const RATE_SELECT = {
  id: true,
  platform: true,
  permalinkUrl: true,
  connectedAccountId: true,
  viewCount: true,
  excludeFromEarnings: true,
  markedIrrelevantAt: true,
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
  unifiedVideoLink: { select: { unifiedVideoId: true } },
} as const;

/** Rows that can ever count: videos, not excluded, not irrelevant. */
export const PAYABLE_WHERE = {
  mediaType: { in: ["VIDEO", "REELS", "REEL"] },
  excludeFromEarnings: false,
  markedIrrelevantAt: null,
} satisfies Prisma.PlatformPostWhereInput;

export type RateRow = RateSnapshotRow & {
  id: string;
  platform: string;
  permalinkUrl?: string | null;
  connectedAccountId: string;
  viewCount: number;
  excludeFromEarnings: boolean;
  markedIrrelevantAt: Date | null;
  manualEarningsOverride: Prisma.Decimal | number | null;
  unifiedVideoLink: { unifiedVideoId: string } | null;
};

export interface PaySum {
  sum: number;
  n: number;
}

/** One video's pay, or null when it is unpayable or an unknown reading. */
function videoPay(
  best: RateRow,
  override: number | null,
  fallback: FallbackRate,
): number | null {
  if (override !== null) return Number.isFinite(override) ? override : null;
  const rate = resolveRowRate(best, fallback);
  const payable =
    rate.paymentPerVideo > 0 ||
    rate.viewBonuses.length > 0 ||
    hasCpmComponent({ ratePerUnit: rate.cpmRatePerUnit, tiers: rate.cpmTiers });
  if (!payable) return null;
  const views = best.viewCount ?? 0;
  const base = views >= rate.basePayMinViews ? rate.paymentPerVideo : 0;
  const earned = base + cpmPayForRate(views, rate).toNumber();
  if (earned <= 0 && views <= 0) return null; // unknown reading
  return Number.isFinite(earned) ? earned : null;
}

/**
 * Pure: pay sums per key, one entry per clip. `keyOf` names a row's bucket
 * (null = skip it); `fallbackOf` gives a legacy row's rate.
 */
export function sumPayByKey(
  rows: readonly RateRow[],
  keyOf: (row: RateRow) => string | null,
  fallbackOf: (row: RateRow) => FallbackRate = () => NO_FALLBACK,
): Map<string, PaySum> {
  const groups = new Map<string, RateRow[]>();
  for (const row of dropCrossRailCopies([...rows])) {
    if (row.excludeFromEarnings || row.markedIrrelevantAt) continue;
    const g = row.unifiedVideoLink?.unifiedVideoId ?? `row:${row.id}`;
    const list = groups.get(g) ?? [];
    list.push(row);
    groups.set(g, list);
  }
  const out = new Map<string, PaySum>();
  for (const members of groups.values()) {
    const best = members.reduce((a, b) =>
      b.viewCount > a.viewCount || (b.viewCount === a.viewCount && b.id > a.id) ? b : a,
    );
    const key = keyOf(best);
    if (key === null) continue;
    const withOverride = members.find((m) => m.manualEarningsOverride != null);
    const pay = videoPay(
      best,
      withOverride ? toNumOrNull(withOverride.manualEarningsOverride) : null,
      fallbackOf(best),
    );
    if (pay === null) continue;
    const cur = out.get(key) ?? { sum: 0, n: 0 };
    cur.sum += pay;
    cur.n += 1;
    out.set(key, cur);
  }
  return out;
}

/** Pure: the mean per-video pay of the payable, known clips. null = none. */
export function averagePayPerVideo(rows: readonly RateRow[]): number | null {
  const all = sumPayByKey(rows, () => "all").get("all");
  return all && all.n > 0 ? Math.round((all.sum / all.n) * 100) / 100 : null;
}

let cached: { at: number; value: number | null } | null = null;
let inflight: Promise<number | null> | null = null;

/**
 * Ripple's 30-day average pay per video, or null when there is none or the
 * read fails (the estimate then uses its other sources; a failure here must
 * never sink the whole loss read). Cached per instance for an hour; one read
 * at a time. Prod 2026-10-19: the planner serves this from
 * PlatformPost(connectedAccountId, platform, postedAt) in a nested loop over
 * ~540 live accounts, ~16 ms for ~7.1k rows, so no extra index.
 */
export function getPlatformAvgPerVideo(now: Date = new Date()): Promise<number | null> {
  if (cached && now.getTime() - cached.at < TTL_MS) return Promise.resolve(cached.value);
  if (inflight) return inflight;
  const read = prisma.platformPost
    .findMany({
      where: {
        ...PAYABLE_WHERE,
        postedAt: { gte: new Date(now.getTime() - WINDOW_MS), lte: now },
        connectedAccount: { disconnectedAt: null, campaignId: { not: null } },
      },
      orderBy: { postedAt: "desc" },
      take: PLATFORM_ROW_CAP,
      select: RATE_SELECT,
    })
    .then((posts) => {
      const value = averagePayPerVideo(posts);
      cached = { at: now.getTime(), value };
      return value;
    })
    .catch((err: unknown) => {
      console.error("[finances] platform average per video failed", err);
      return null;
    })
    .finally(() => {
      if (inflight === read) inflight = null;
    });
  inflight = read;
  return read;
}

/**
 * One creator's pay sums per deal for clips posted BEFORE `before`: the part
 * of the all-time averages the calendar's windowed loss read does not hold.
 * null when the read fails (levels 2 and 4 then see only the window).
 */
export async function priorPayByDeal(args: {
  accountToDeal: ReadonlyMap<string, { id: string; fallback: FallbackRate }>;
  before: Date;
}): Promise<Record<string, PaySum> | null> {
  const accountIds = [...args.accountToDeal.keys()];
  if (accountIds.length === 0) return {};
  try {
    const posts = await prisma.platformPost.findMany({
      where: {
        ...PAYABLE_WHERE,
        connectedAccountId: { in: accountIds },
        connectedAccount: { disconnectedAt: null },
        postedAt: { lt: args.before },
      },
      select: RATE_SELECT,
    });
    const sums = sumPayByKey(
      posts,
      (row) => args.accountToDeal.get(row.connectedAccountId)?.id ?? null,
      (row) => args.accountToDeal.get(row.connectedAccountId)?.fallback ?? NO_FALLBACK,
    );
    return Object.fromEntries(sums);
  } catch (err) {
    console.error("[finances] prior pay per deal failed", err);
    return null;
  }
}

/** Test hook. */
export function resetPlatformAvgCache(): void {
  cached = null;
  inflight = null;
}
