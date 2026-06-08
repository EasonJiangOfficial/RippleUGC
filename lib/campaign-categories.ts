/**
 * Pure categorization for the creator "Your Campaigns" page.
 *
 * A creator's campaign list is a flat array of `Campaign` rows. Each row may be:
 *   - own           → no external brand (`brandId == null` / no `brand`)
 *   - community     → owning brand is a metrics-only COMMUNITY org
 *   - partneredBrand → owning brand is a regular (non-community) BRAND org
 *
 * This module is CLIENT-SAFE: it imports the COMMUNITY discriminator from
 * `@/lib/community/constants` (pure value, no Prisma/ioredis) — NEVER from the
 * `@/lib/community` barrel, which re-exports server-only modules and would drag
 * Prisma into the browser bundle and break `next build`.
 */
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";

/** Minimal brand shape needed to categorize — matches the `/api/campaigns` payload. */
export interface CategorizableBrand {
  orgType?: "BRAND" | "COMMUNITY" | null;
}

/** Minimal campaign shape needed to categorize. */
export interface CategorizableCampaign {
  brandId: string | null;
  brand: CategorizableBrand | null;
}

/** The three buckets rendered as distinct sections, preserving input order. */
export interface CategorizedCampaigns<T> {
  /** Creator's own campaigns — no external brand. */
  own: T[];
  /** Community programs the creator is a member of (brand orgType === COMMUNITY). */
  communities: T[];
  /** Campaigns from external partner brands (regular brand, not a community). */
  partneredBrands: T[];
}

/**
 * Split a creator's campaigns into the three on-page sections.
 *
 * Categorization is driven entirely by each campaign's `brand` relationship —
 * the membership join (`/api/campaigns/connect`) already materializes a
 * brand-linked campaign row, so a single per-campaign pass covers all buckets.
 *
 * Returns NEW arrays (immutable — never mutates the input). Order within each
 * bucket follows the input order, so existing sort (createdAt asc) is preserved.
 */
export function categorizeCampaigns<T extends CategorizableCampaign>(
  campaigns: readonly T[],
): CategorizedCampaigns<T> {
  const own: T[] = [];
  const communities: T[] = [];
  const partneredBrands: T[] = [];

  for (const campaign of campaigns) {
    if (isCommunityCampaign(campaign)) {
      communities.push(campaign);
    } else if (isPartneredBrandCampaign(campaign)) {
      partneredBrands.push(campaign);
    } else {
      own.push(campaign);
    }
  }

  return { own, communities, partneredBrands };
}

/** A community campaign: owning brand exists and its org is a COMMUNITY. */
export function isCommunityCampaign(campaign: CategorizableCampaign): boolean {
  return Boolean(campaign.brand) && campaign.brand?.orgType === COMMUNITY_ORG_TYPE;
}

/**
 * A partnered-brand campaign: linked to an external brand whose org is NOT a
 * community. A `brandId` with a missing/undefined `brand.orgType` (older API
 * payloads that didn't carry orgType) still counts as a partner brand, since a
 * brand link without the COMMUNITY discriminator is a regular brand.
 */
export function isPartneredBrandCampaign(campaign: CategorizableCampaign): boolean {
  if (isCommunityCampaign(campaign)) return false;
  return campaign.brandId != null || Boolean(campaign.brand);
}

/** An own campaign: no external brand at all. */
export function isOwnCampaign(campaign: CategorizableCampaign): boolean {
  return campaign.brandId == null && !campaign.brand;
}

/**
 * Filter a flat campaign list down to the ones a creator can actually POST to.
 *
 * Communities (owning brand orgType === "COMMUNITY") are metrics-only programs —
 * a creator can VIEW their stats but cannot publish content into them, so they
 * must NOT appear in any postable-campaign picker (e.g. the Post Planner
 * slide-out's "Campaign" selector). Own campaigns and partnered-brand campaigns
 * are both postable and are kept.
 *
 * Returns a NEW array (immutable — never mutates the input), preserving order.
 */
export function excludeCommunityCampaigns<T extends CategorizableCampaign>(
  campaigns: readonly T[],
): T[] {
  return campaigns.filter((c) => !isCommunityCampaign(c));
}
