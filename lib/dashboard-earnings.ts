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
  resolveViewAggregationMode,
  groupPayViews,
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
  /**
   * PER_VIDEO (default) | COMBINED_BRACKETED | COMBINED_FLAT — how the CPM
   * rate tiers are evaluated. Carried through the CANONICAL snapshot path
   * (calcSnapshotDashboardEarnings → computeAggregatePay). The current-rate
   * community rollups (calcDashboardEarnings) price CPM per-video and DO NOT
   * apply COMBINED — their sole live consumer configures no CPM.
   */
  tierEvaluationMode?: string | null;
  /** Stack 2: HIGHEST (default) | COMBINED cross-platform view aggregation. */
  viewAggregationMode?: string | null;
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

  // Lane sums per (config × account). cpmMode REPLACE is non-additive (max),
  // so composing per video then summing inflates the total (sum of maxes >=
  // max of sums) and disagrees with computeAggregatePay (Bugbot, PR #341).
  // Account granularity is the closest this slim row shape (no userId)
  // allows to the canonical per-creator deal; exact for single-account
  // creators, and the sole live consumer (creator-analytics) configures no
  // CPM on this path, so the gap is unreachable today.
  const configIds = new Map<CampaignConfig, number>();
  const deals = new Map<
    string,
    { config: CampaignConfig; baseBonus: number; cpm: number }
  >();
  const fold = (views: number, accountId: string) => {
    const config = accountToCampaign.get(accountId);
    if (!config) return;
    let id = configIds.get(config);
    if (id === undefined) {
      id = configIds.size;
      configIds.set(config, id);
    }
    const key = `${id}::${accountId}`;
    const lanes = _applyConfigLanes(views, config);
    const prev = deals.get(key) ?? { config, baseBonus: 0, cpm: 0 };
    deals.set(key, {
      config,
      baseBonus: prev.baseBonus + lanes.baseBonus,
      cpm: prev.cpm + lanes.cpm,
    });
  };

  // Grouped videos pay once per group — best platform under HIGHEST
  // (byte-identical to the historical max), platform SUM under COMBINED
  // (stack 2), resolved from the group's own campaign config.
  for (const [uvId, views] of groupedByUnified) {
    const firstAccountId = groupedFirstAccountId.get(uvId);
    if (!firstAccountId) continue;
    const mode = resolveViewAggregationMode(
      accountToCampaign.get(firstAccountId),
    );
    fold(Math.max(0, groupPayViews(views, mode)), firstAccountId);
  }
  // Standalone videos pay each (O(standalone)).
  for (const post of standalone) fold(post.viewCount, post.accountId);

  // Compose each deal ONCE (mirrors computeAggregatePay's cpmMode rule).
  let totalEarnings = 0;
  for (const deal of deals.values()) {
    totalEarnings +=
      deal.config.cpmMode === "REPLACE"
        ? Math.max(deal.baseBonus, deal.cpm)
        : deal.baseBonus + deal.cpm;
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
  /** Stable post id — deterministic best-platform + latest-deal tie-break (F3). */
  id: string;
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
  /** Stack 2: HIGHEST (default) | COMBINED cross-platform view aggregation. */
  viewAggregationMode?: string | null;
  /**
   * Stack 2 — fixed per-cycle retainer (ESTIMATE ONLY). When enabled with a
   * positive amount, calcSnapshotDashboardEarnings adds ONE retainer per
   * campaign (not per account, not per video) to the dashboard total —
   * mirroring the pay-cycle engine, which pays it to every roster member
   * including zero-post creators. Absent/false/≤0 keeps the total
   * byte-identical (the pre-retainer behavior).
   */
  retainerEnabled?: boolean;
  retainerAmount?: number | null;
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

  // Stack 2 retainer (ESTIMATE ONLY): one fixed amount per campaign the creator
  // is on that enables it — keyed by campaignId (deduped across the campaign's
  // connected accounts). The pay-cycle engine (lib/pay-cycle-service.ts) is the
  // real ledger; this only reflects the retainer in the dashboard estimate,
  // even for a campaign the creator hasn't posted to yet (zero-post members are
  // still owed it). Empty map ⇒ total is byte-identical to the pre-retainer path.
  const retainerByCampaign = new Map<string, number>();
  for (const scope of accountScopes.values()) {
    const amount = scope.retainerAmount ?? 0;
    if (scope.retainerEnabled === true && Number.isFinite(amount) && amount > 0) {
      retainerByCampaign.set(scope.campaignId, amount);
    }
  }

  // Best-platform row drives rate + campaign attribution; inputs collect
  // per campaign so each campaign's bonus aggregates over ITS videos only.
  const inputsByCampaign = new Map<string, AggregateVideoInput[]>();
  for (const rows of groups.values()) {
    // Equal-view ties break on the stable post id so `best` (and the dealKey
    // sourced from it) is deterministic across surfaces (F3).
    const best = rows.reduce((a, b) =>
      b.viewCount > a.viewCount ||
      (b.viewCount === a.viewCount && b.id > a.id)
        ? b
        : a,
    );
    const scope = accountScopes.get(best.connectedAccountId);
    if (!scope) continue;
    const override =
      rows.find((r) => r.manualEarningsOverride !== null)
        ?.manualEarningsOverride ?? null;
    const inputs = inputsByCampaign.get(scope.campaignId) ?? [];
    inputs.push({
      // Stack 2: payable views — best-platform max under HIGHEST
      // (byte-identical), the group's platform SUM under COMBINED.
      bestViews: groupPayViews(
        rows.map((r) => r.viewCount),
        resolveViewAggregationMode(scope),
      ),
      rate: resolveRowRate(best, scope.fallback),
      override,
      excluded: rows.some((r) => r.excludeFromEarnings),
      postedAt: best.postedAt,
      dealKey: best.id,
    });
    inputsByCampaign.set(scope.campaignId, inputs);
  }

  let total = new Prisma.Decimal(0);
  for (const inputs of inputsByCampaign.values()) {
    total = total.plus(computeAggregatePay(inputs).totalPay);
  }
  // Add each retainer campaign's fixed amount ONCE (see retainerByCampaign
  // above) — independent of whether the creator has posted to it.
  for (const amount of retainerByCampaign.values()) {
    total = total.plus(amount);
  }
  return toNum(total);
}

/**
 * One video's UNCOMPOSED pay lanes: base+bonus, and the CPM component.
 * Composition (cpmMode ADD/REPLACE) happens once per deal in the caller —
 * never per video (Bugbot, PR #341).
 */
function _applyConfigLanes(
  bestViews: number,
  config: CampaignConfig,
): { baseBonus: number; cpm: number } {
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
  const baseBonus =
    bonus > 0
      ? config.viewBonusMode === "ADD"
        ? basePay + bonus
        : Math.max(basePay, bonus)
      : basePay;
  return { baseBonus, cpm };
}
