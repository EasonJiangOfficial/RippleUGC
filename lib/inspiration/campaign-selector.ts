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

/** A live brand deal from GET /api/inspiration/deals. */
export interface InspirationBrandDealRow {
  readonly id: string;
  readonly name: string;
  readonly brandName: string | null;
}

/**
 * Options for the live brand deals on Ripple. Same-named deals stay apart:
 * "Brand · Deal" when the deal has a brand, else the deal name. The server
 * already sorts by brand, then name, and drops deals the user holds.
 */
export function inspirationBrandDealOptions(
  deals: readonly InspirationBrandDealRow[] | null | undefined,
): InspirationCampaignOption[] {
  if (!deals) return [];
  return deals.map((d) => ({
    id: d.id,
    name: d.brandName ? `${d.brandName} · ${d.name}` : d.name,
  }));
}
