import { nameSimilarity } from "@/lib/campaign/name-match";

export interface BrandSuggestionCandidate {
  brandId: string;
  brandName: string | null;
  email: string;
  campaignNames: readonly string[];
}

export interface RankedBrandSuggestion {
  brandId: string;
  brandName: string | null;
  email: string;
  score: number;
}

/**
 * Rank BRAND orgs by campaign-name token overlap with a creator's campaigns.
 * Suggestion-only — never drives an automatic write.
 */
export function rankBrandSuggestions(
  creatorCampaignNames: readonly string[],
  brands: readonly BrandSuggestionCandidate[],
  minScore = 0.1,
): RankedBrandSuggestion[] {
  if (creatorCampaignNames.length === 0) return [];

  const ranked: RankedBrandSuggestion[] = [];

  for (const brand of brands) {
    const brandSide =
      brand.campaignNames.length > 0
        ? brand.campaignNames
        : brand.brandName
          ? [brand.brandName]
          : [];

    if (brandSide.length === 0) continue;

    let best = 0;
    for (const creatorName of creatorCampaignNames) {
      for (const brandName of brandSide) {
        best = Math.max(best, nameSimilarity(creatorName, brandName));
      }
    }

    if (best >= minScore) {
      ranked.push({
        brandId: brand.brandId,
        brandName: brand.brandName,
        email: brand.email,
        score: best,
      });
    }
  }

  ranked.sort((a, b) => b.score - a.score || (a.brandName ?? "").localeCompare(b.brandName ?? ""));
  return ranked;
}
