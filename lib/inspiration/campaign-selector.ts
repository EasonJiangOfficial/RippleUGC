/**
 * Video Inspiration campaign picker.
 *
 * The top dropdown on Tracked competitors / Video Inspiration must list the
 * creator's CAMPAIGNS (id + name), never communities / "UGC Program" rows.
 * Selecting an option scopes tracked + same-campaign creators to THAT campaign.
 *
 * COMMUNITY-org campaigns are the community's program replica (often named
 * "{Community} UGC Program"). Those belong on the Communities nav, not here —
 * picking one would scope Same-Campaign Creators to community members.
 */
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";

/** Minimal campaign row from GET /api/campaigns (brand.orgType is the discriminator). */
export interface InspirationCampaignSelectorRow {
  readonly id: string;
  readonly name: string;
  readonly brand?: { readonly orgType?: string | null } | null;
}

export interface InspirationCampaignOption {
  readonly id: string;
  readonly name: string;
}

/** True when this row is a community / UGC Program, not a creator campaign. */
export function isCommunityCampaignRow(
  row: InspirationCampaignSelectorRow,
): boolean {
  return row.brand?.orgType === COMMUNITY_ORG_TYPE;
}

/**
 * Dropdown options for Video Inspiration. Drops COMMUNITY-org rows so a
 * program like "Creator Catalyst UGC Program" cannot become the selected scope.
 * Personal campaigns (no brand) and partnered BRAND campaigns are kept.
 */
export function inspirationCampaignOptions(
  campaigns: readonly InspirationCampaignSelectorRow[] | null | undefined,
): InspirationCampaignOption[] {
  if (!campaigns || campaigns.length === 0) return [];
  return campaigns
    .filter((c) => !isCommunityCampaignRow(c))
    .map((c) => ({ id: c.id, name: c.name }));
}
