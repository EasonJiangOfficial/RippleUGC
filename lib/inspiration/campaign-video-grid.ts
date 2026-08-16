/**
 * This-campaign inspiration grid: filter by creator, then sort with the
 * shared inspiration keys (Most Recent / Most Viewed).
 */
import {
  parseInspirationCreatorFilter,
  inspirationSourceMatchesFilter,
} from "@/lib/inspiration/video-creator-filter";
import {
  sortInspirationVideos,
  type InspirationVideoSort,
} from "@/lib/inspiration/video-sort";
import type {
  CampaignInspirationSourceWire,
  CampaignVideoCard,
} from "@/lib/inspiration/campaign-videos";

export function filterAndSortCampaignCards(
  sources: readonly CampaignInspirationSourceWire[],
  cards: readonly CampaignVideoCard[],
  filterValue: string,
  sortBy: InspirationVideoSort,
  campaignNicheId: string | null,
): CampaignVideoCard[] {
  const filter = parseInspirationCreatorFilter(filterValue);
  const matchingUsernames = new Set(
    sources
      .filter((s) =>
        inspirationSourceMatchesFilter(s, filter, campaignNicheId),
      )
      .map((s) => s.username),
  );
  const filtered = cards.filter((c) => matchingUsernames.has(c.sourceUsername));
  return sortInspirationVideos(filtered, sortBy);
}
