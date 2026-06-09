/**
 * Dashboard earnings grouping and calculation.
 *
 * Extracted from app/api/dashboard/route.ts so the logic can be
 * unit-tested independently of Prisma and Next.js.
 */
import { toNum } from "@/lib/money";
import { computeCpmPay, type CpmTier } from "@/lib/pay-cpm";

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
  // display boundary). NOT gated by min-views; rides ON TOP of the bonus
  // combination in both modes — REPLACE only compares bonus against BASE.
  const cpm = toNum(
    computeCpmPay(bestViews, {
      ratePerUnit: config.cpmRate ?? null,
      viewUnit: config.cpmViewUnit ?? 1000,
      capViews: config.cpmCapViews ?? null,
      tiers: config.cpmTiers ?? [],
    }),
  );
  const baseAndBonus =
    bonus > 0
      ? config.viewBonusMode === "ADD"
        ? basePay + bonus
        : Math.max(basePay, bonus)
      : basePay;
  return baseAndBonus + cpm;
}
