/**
 * Admin → Stats → Brands: which UGC Deals of a brand are worth a chip.
 *
 * The rule this encodes, and why it exists:
 *
 * The section used to render EVERY deal of every brand as a chip labelled with
 * the deal's name and post count. Deal names repeat verbatim inside a brand —
 * production has one brand with 47 deals all named "Creator Catalyst UGC
 * Program" and all at 0 posts — so 47 chips carried exactly one bit of
 * information ("47 rows exist") that the row's own count already carried, and
 * cost a screen and a half of scrolling to say it.
 *
 * `postCount` is the ONLY field /api/admin/route.ts returns per deal besides
 * `id` and the repeating `name`, so it is the only field that can separate one
 * deal from another. It therefore decides what renders:
 *
 *   · `live`  — deals with posts, biggest first, capped at LIVE_DEAL_CHIPS.
 *               These are the ones an admin can act on.
 *   · `idle`  — how many deals have no posts at all, as a single number.
 *               Never chips: N chips reading "(0)" are N copies of one fact.
 *
 * Brands are ranked by total posts so activity surfaces first, ties broken by
 * deal count then name for a stable order.
 *
 * Pure, so __tests__/admin/brand-deal-summary.test.ts can pin the rule without
 * rendering the tab.
 */

/** Most live-deal chips one brand row may render. Past this the tail folds
 *  into `idle`'s sibling `hiddenLive`, so a 60-deal brand cannot re-grow the
 *  wall of chips the section was built to remove. */
export const LIVE_DEAL_CHIPS = 5;

export interface BrandDeal {
  id: string;
  name: string;
  postCount: number;
}

export interface BrandWithDeals {
  id: string;
  brandName: string | null;
  email: string;
  campaignCount: number;
  campaigns: BrandDeal[];
}

export interface RankedBrand<B extends BrandWithDeals> {
  brand: B;
  /** Deals with posts, descending, at most LIVE_DEAL_CHIPS of them. */
  live: BrandDeal[];
  /** Deals not shown as a chip: every zero-post deal, plus any live overflow. */
  idle: number;
  /** Total posts across all of the brand's deals — the sort key. */
  totalPosts: number;
}

export function rankBrandsByActivity<B extends BrandWithDeals>(
  brands: B[],
): RankedBrand<B>[] {
  return brands
    .map((brand) => {
      const deals = brand.campaigns ?? [];
      const withPosts = deals
        .filter((c) => c.postCount > 0)
        .sort((a, b) => b.postCount - a.postCount || a.name.localeCompare(b.name));
      const live = withPosts.slice(0, LIVE_DEAL_CHIPS);
      return {
        brand,
        live,
        idle: deals.length - live.length,
        totalPosts: deals.reduce((sum, c) => sum + c.postCount, 0),
      };
    })
    .sort(
      (a, b) =>
        b.totalPosts - a.totalPosts ||
        b.brand.campaignCount - a.brand.campaignCount ||
        (a.brand.brandName || a.brand.email).localeCompare(
          b.brand.brandName || b.brand.email,
        ),
    );
}
