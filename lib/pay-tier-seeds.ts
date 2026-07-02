/**
 * Default view-bonus tier seeds for the pay editors.
 *
 * Owner UX ("users shouldn't have to learn the app"): when a creator or brand
 * opens a view-bonus editor and the campaign has NO tiers yet, the editor
 * pre-seeds these five common view thresholds so the user only types the pay
 * amounts. Seeded rows the user leaves with a blank/0 bonus are dropped by
 * each editor's save filter (views > 0 && bonus > 0), so an untouched seed
 * never persists.
 *
 * Used by:
 *   - app/campaigns/[id]/page.tsx        (creator campaign pay editor)
 *   - app/brand/payments/page.tsx        (brand campaign pay editor)
 *   - components/finances/CampaignPayEditor.tsx (finances inline pay editor)
 */

export interface SeedViewBonusTier {
  views: number;
  bonus: number;
}

export const DEFAULT_VIEW_BONUS_TIER_SEEDS: readonly SeedViewBonusTier[] = [
  { views: 10_000, bonus: 0 },
  { views: 50_000, bonus: 0 },
  { views: 100_000, bonus: 0 },
  { views: 500_000, bonus: 0 },
  { views: 1_000_000, bonus: 0 },
];

/** Fresh, mutable copies of the seed rows (never hand out the constant). */
export function seedViewBonusTiers(): SeedViewBonusTier[] {
  return DEFAULT_VIEW_BONUS_TIER_SEEDS.map((tier) => ({ ...tier }));
}
