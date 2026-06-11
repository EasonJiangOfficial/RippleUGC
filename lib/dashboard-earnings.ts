/**
 * Dashboard earnings grouping and calculation.
 *
 * Extracted from app/api/dashboard/route.ts so the logic can be
 * unit-tested independently of Prisma and Next.js.
 *
 * Two families live here:
 *   - calcSnapshotDashboardEarnings — the CREATOR dashboard total. Routes
 *     every row through the shared snapshot-aware pay path
 *     (lib/pay-aggregate.ts): per-post rate snapshots, manual overrides and
 *     the per-campaign aggregate view bonus, exactly like the pay cycle.
 *   - calcDashboardEarnings / calcDashboardEarningsWithOverrides — the
 *     COMMUNITY/coaching rollups, which by design price at the CURRENT
 *     campaign rate (see app/api/community/dashboard/aggregate.ts for why
 *     snapshots are deliberately not used there).
 */
import { Prisma } from "@prisma/client";
import { toNum } from "@/lib/money";
import { computeCpmPay, type CpmTier } from "@/lib/pay-cpm";
import {
  resolveRowRate,
  computeAggregatePay,
  type AggregateVideoInput,
  type FallbackRate,
  type RateSnapshotRow,
} from "@/lib/pay-aggregate";

export interface CampaignConfig {
  paymentPerVideo: number;
  basePayMinViews: number;
  viewBonuses: { views: number; bonus: number }[];
  viewBonusMode: string;
  /**
   * CPM component (composable with base + bonuses — lib/pay-cpm.ts).
   * Optional so legacy callers/fixtures without CPM keep working: absent or
   * null = no CPM component.
   */
  cpmRate?: number | null;
  cpmViewUnit?: number;
  cpmCapViews?: number | null;
  cpmTiers?: CpmTier[];
  /** ADD (default) = CPM on top; REPLACE = better of the two lanes. */
  cpmMode?: string | null;
  /** CPM starting floor — absent/null/0 = counts from the first view. */
  cpmMinViews?: number | null;
}

export interface PlatformPostSlim {
  viewCount: number;
  connectedAccountId: string;
  unifiedVideoLink: { unifiedVideoId: string } | null;
}

/**
 * A {@link PlatformPostSlim} that may carry a manual per-video earnings override.
 * When non-null, the override is the truth for this video's pay — it bypasses
 * all base-pay / min-views / bonus calc, mirroring `lib/pay-cycle-service.ts`
 * and `manualEarningsOverride` on the PlatformPost model. Collapse the Decimal
 * to a plain number via `lib/money::toNum` at the boundary before passing it in.
 */
export interface PlatformPostSlimWithOverride extends PlatformPostSlim {
  /** Manual per-video earnings override (already toNum'd), or null. */
  manualEarningsOverride: number | null;
}

/**
 * Calculate total earnings from a list of platform posts.
 *
 * Logic:
 *  - Posts with a unifiedVideoId are grouped; only the MAX viewCount
 *    across the group is used (cross-platform deduplication).
 *  - Standalone posts (no unifiedVideoId) are calculated individually.
 *  - Campaign config is looked up via accountId → CampaignConfig map.
 *    For grouped videos the FIRST post's accountId determines the config.
 *
 * Time complexity: O(n) — single grouping pass, then O(groups) + O(standalone).
 */
export function calcDashboardEarnings(
  platformPosts: PlatformPostSlim[],
  accountToCampaign: Map<string, CampaignConfig>,
): number {
  // O(n) single pass: build both the view-list map and the
  // uvId → firstAccountId map simultaneously.
  const groupedByUnified = new Map<string, number[]>();
  const groupedFirstAccountId = new Map<string, string>();
  const standalone: { viewCount: number; accountId: string }[] = [];

  for (const post of platformPosts) {
    const uvId = post.unifiedVideoLink?.unifiedVideoId;
    if (uvId) {
      const views = groupedByUnified.get(uvId) ?? [];
      views.push(post.viewCount);
      groupedByUnified.set(uvId, views);
      if (!groupedFirstAccountId.has(uvId)) {
        groupedFirstAccountId.set(uvId, post.connectedAccountId);
      }
    } else {
      standalone.push({ viewCount: post.viewCount, accountId: post.connectedAccountId });
    }
  }

  let totalEarnings = 0;

  // Earnings for grouped videos (O(groups))
  for (const [uvId, views] of groupedByUnified) {
    const firstAccountId = groupedFirstAccountId.get(uvId);
    if (!firstAccountId) continue;
    const config = accountToCampaign.get(firstAccountId);
    if (!config) continue;
    totalEarnings += _applyConfig(Math.max(0, ...views), config);
  }

  // Earnings for standalone videos (O(standalone))
  for (const post of standalone) {
    const config = accountToCampaign.get(post.accountId);
    if (!config) continue;
    totalEarnings += _applyConfig(post.viewCount, config);
  }

  return totalEarnings;
}

/**
 * Like {@link calcDashboardEarnings}, but honours per-video manual overrides
 * OVERRIDE-FIRST: any video (standalone post, or a cross-platform UnifiedVideo
 * group where ANY platform row carries a `manualEarningsOverride`) is paid that
 * override and SKIPS base/min/bonus calc entirely — mirroring
 * `lib/pay-cycle-service.ts`. Non-overridden videos fall through to the exact
 * current-rate calc in {@link calcDashboardEarnings} (cross-platform dedup on
 * MAX views, base/min/bonus rules).
 *
 * Implementation: partition the posts into "overridden" and "the rest", sum the
 * (de-duped) overrides directly, then run the standard calc on the remainder and
 * add the two. De-dup for overrides is scoped per UnifiedVideo group — an
 * overridden cross-platform video pays its override ONCE; ALL of that group's
 * platform rows are removed from the base-rate calc so it is never double-paid.
 *
 * Time complexity: O(n) — one pass to find overridden groups, one to partition,
 * then the O(n) base calc on the remainder.
 */
export function calcDashboardEarningsWithOverrides(
  platformPosts: PlatformPostSlimWithOverride[],
  accountToCampaign: Map<string, CampaignConfig>,
): number {
  // First pass: collect the override amount per UnifiedVideo group (any row's
  // non-null override wins; first seen is kept) and mark standalone overrides.
  const overrideByGroup = new Map<string, number>(); // uvId → override
  for (const post of platformPosts) {
    const uvId = post.unifiedVideoLink?.unifiedVideoId;
    if (uvId && post.manualEarningsOverride != null && !overrideByGroup.has(uvId)) {
      overrideByGroup.set(uvId, post.manualEarningsOverride);
    }
  }

  let overrideTotal = 0;
  // Sum each overridden UnifiedVideo group ONCE.
  for (const amount of overrideByGroup.values()) overrideTotal += amount;

  // Partition: drop every row belonging to an overridden group (paid above),
  // pay standalone-overridden rows directly, and keep the rest for the base calc.
  const remainder: PlatformPostSlim[] = [];
  for (const post of platformPosts) {
    const uvId = post.unifiedVideoLink?.unifiedVideoId;
    if (uvId && overrideByGroup.has(uvId)) {
      // Already accounted for via overrideByGroup — skip entirely.
      continue;
    }
    if (!uvId && post.manualEarningsOverride != null) {
      // Standalone override → pay it directly, exclude from the base calc.
      overrideTotal += post.manualEarningsOverride;
      continue;
    }
    remainder.push(post);
  }

  return overrideTotal + calcDashboardEarnings(remainder, accountToCampaign);
}

/**
 * A PlatformPost row carrying its pay-rate snapshot, override and exclusion
 * flags — everything the snapshot-aware creator-dashboard total needs.
 */
export interface SnapshotPostRow extends RateSnapshotRow {
  viewCount: number;
  connectedAccountId: string;
  postedAt: Date | null;
  excludeFromEarnings: boolean;
  /** Manual per-video override (Decimal money column), or null. */
  manualEarningsOverride: Prisma.Decimal | null;
  unifiedVideoLink: { unifiedVideoId: string } | null;
}

/** Campaign identity + current-rate fallback for one connected account. */
export interface CampaignRateScope {
  campaignId: string;
  fallback: FallbackRate;
}

/**
 * The creator-dashboard earnings total through the CANONICAL pay path
 * (lib/pay-aggregate.ts) — the same number the pay cycle / finances pay:
 *
 *   - Each row's rate resolves from its SNAPSHOT (resolveRowRate), falling
 *     back to the campaign's current rate only for legacy no-snapshot rows —
 *     a campaign rate edit never reprices already-synced posts.
 *   - manualEarningsOverride wins for that video; excluded videos pay $0
 *     and don't feed the bonus aggregate.
 *   - Cross-platform (UnifiedVideo) groups pay ONCE on the best platform.
 *   - The view bonus is ONE aggregate tier PER CAMPAIGN matched on the
 *     summed best-platform views (computeAggregatePay) — never per-video.
 *
 * Returns the summed total in plain dollars (Decimal math internally,
 * collapsed once at this display boundary).
 */
export function calcSnapshotDashboardEarnings(
  posts: SnapshotPostRow[],
  accountScopes: Map<string, CampaignRateScope>,
): number {
  // Group rows into videos: unified groups collapse cross-platform copies,
  // unmatched rows stand alone (keyed by index — identity is irrelevant).
  const groups = new Map<string, SnapshotPostRow[]>();
  for (let i = 0; i < posts.length; i++) {
    const post = posts[i];
    const uvId = post.unifiedVideoLink?.unifiedVideoId;
    const key = uvId ? `u:${uvId}` : `s:${i}`;
    const list = groups.get(key) ?? [];
    list.push(post);
    groups.set(key, list);
  }

  // Best-platform row drives rate + campaign attribution; inputs collect
  // per campaign so each campaign's bonus aggregates over ITS videos only.
  const inputsByCampaign = new Map<string, AggregateVideoInput[]>();
  for (const rows of groups.values()) {
    const best = rows.reduce((a, b) => (b.viewCount > a.viewCount ? b : a));
    const scope = accountScopes.get(best.connectedAccountId);
    if (!scope) continue;
    const override =
      rows.find((r) => r.manualEarningsOverride !== null)
        ?.manualEarningsOverride ?? null;
    const inputs = inputsByCampaign.get(scope.campaignId) ?? [];
    inputs.push({
      bestViews: best.viewCount,
      rate: resolveRowRate(best, scope.fallback),
      override,
      excluded: rows.some((r) => r.excludeFromEarnings),
      postedAt: best.postedAt,
    });
    inputsByCampaign.set(scope.campaignId, inputs);
  }

  let total = new Prisma.Decimal(0);
  for (const inputs of inputsByCampaign.values()) {
    total = total.plus(computeAggregatePay(inputs).totalPay);
  }
  return toNum(total);
}

function _applyConfig(bestViews: number, config: CampaignConfig): number {
  const basePay =
    config.basePayMinViews > 0 && bestViews < config.basePayMinViews
      ? 0
      : config.paymentPerVideo;
  let bonus = 0;
  if (bestViews > 0 && config.viewBonuses.length > 0) {
    const sorted = [...config.viewBonuses].sort((a, b) => a.views - b.views);
    for (const tier of sorted) {
      if (bestViews >= tier.views) bonus = tier.bonus;
    }
  }
  // Per-video CPM component (Decimal math in lib/pay-cpm, collapsed at this
  // display boundary). NOT gated by the base-pay min-views (the schedule
  // applies its own cpmMinViews floor); bonus REPLACE only compares the
  // bonus against BASE.
  const cpm = toNum(
    computeCpmPay(bestViews, {
      ratePerUnit: config.cpmRate ?? null,
      viewUnit: config.cpmViewUnit ?? 1000,
      capViews: config.cpmCapViews ?? null,
      tiers: config.cpmTiers ?? [],
      minViews: config.cpmMinViews ?? null,
    }),
  );
  const baseAndBonus =
    bonus > 0
      ? config.viewBonusMode === "ADD"
        ? basePay + bonus
        : Math.max(basePay, bonus)
      : basePay;
  // cpmMode composition (mirrors lib/pay-aggregate computeAggregatePay):
  // ADD = CPM on top; REPLACE = the better of the two lanes.
  return config.cpmMode === "REPLACE"
    ? Math.max(baseAndBonus, cpm)
    : baseAndBonus + cpm;
}
