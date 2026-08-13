/** Video Inspiration grid — creator-scope filter modes. */
import {
  isManualInspirationOrigin,
  type InspirationOrigin,
} from "@/lib/inspiration/partition-by-origin";

export type InspirationCreatorFilter =
  | { kind: "all" }
  | { kind: "campaign" }
  | { kind: "niche" }
  | { kind: "username"; username: string };

export interface InspirationFilterableSource {
  username: string;
  origin?: InspirationOrigin | null;
  popularNicheId?: string | null;
}

/** Parse the <select> value into a typed filter. */
export function parseInspirationCreatorFilter(
  value: string,
): InspirationCreatorFilter {
  if (value === "all") return { kind: "all" };
  if (value === "campaign") return { kind: "campaign" };
  if (value === "niche") return { kind: "niche" };
  return { kind: "username", username: value };
}

/**
 * Does this inspiration source belong in the current video grid filter?
 *
 * - all: every tracked source (manual + same-campaign)
 * - campaign: origin=CAMPAIGN peers only
 * - niche: PublicCreator.popularNicheId matches the campaign's niche
 * - username: single handle
 */
export function inspirationSourceMatchesFilter(
  source: InspirationFilterableSource,
  filter: InspirationCreatorFilter,
  campaignNicheId: string | null,
): boolean {
  switch (filter.kind) {
    case "all":
      return true;
    case "campaign":
      return !isManualInspirationOrigin(source.origin);
    case "niche":
      return (
        campaignNicheId != null &&
        source.popularNicheId != null &&
        source.popularNicheId === campaignNicheId
      );
    case "username":
      return source.username === filter.username;
    default: {
      const _exhaustive: never = filter;
      return _exhaustive;
    }
  }
}
