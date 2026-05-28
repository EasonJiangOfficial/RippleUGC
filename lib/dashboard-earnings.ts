/**
 * Dashboard earnings grouping and calculation.
 *
 * Extracted from app/api/dashboard/route.ts so the logic can be
 * unit-tested independently of Prisma and Next.js.
 */

export interface CampaignConfig {
  paymentPerVideo: number;
  basePayMinViews: number;
  viewBonuses: { views: number; bonus: number }[];
  viewBonusMode: string;
}

export interface PlatformPostSlim {
  viewCount: number;
  connectedAccountId: string;
  unifiedVideoLink: { unifiedVideoId: string } | null;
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
  return bonus > 0
    ? config.viewBonusMode === "ADD"
      ? basePay + bonus
      : Math.max(basePay, bonus)
    : basePay;
}
