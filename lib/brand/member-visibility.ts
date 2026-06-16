/**
 * The MEMBER-VISIBILITY account scope for brand-side per-creator surfaces
 * (owner-approved rule, mirrors GET /api/brand/creators/[id]/videos):
 *
 *  - accounts attached to THIS brand's campaigns (the payable, canonical
 *    lens), PLUS
 *  - the member's PERSONAL-campaign accounts (campaign.brandId IS NULL) and
 *    accounts with no campaign at all — visible as DISPLAY data;
 *  - EXCLUDED, hard privacy line (#244): accounts attached to ANOTHER
 *    brand's campaign (campaign.brandId set and not this brand) can never
 *    match any clause — another brand's content is excluded STRUCTURALLY,
 *    not by filtering.
 *
 * Both null-side clauses are needed: a null campaignId does not match the
 * `campaign` relation filter. `disconnectedAt: null` matches the canonical
 * brand lens everywhere (lib/brand/overview.ts, worker/creator-trend-
 * alerts.ts) — a disconnected account's old videos neither count nor display.
 *
 * Used by the brand creator-detail METRICS routes (GET /api/brand/creators/
 * [id] and .../cadence) so their KPIs/charts aggregate the SAME post set the
 * Videos ledger displays. The ledger route itself keeps its two SEPARATE
 * queries (payable vs display-only) because pay math may only ever run on
 * the brand-campaign-scoped posts.
 */
import type { Prisma } from "@prisma/client";

export function memberVisibleAccountWhere(
  creatorId: string,
  brandId: string,
): Prisma.ConnectedAccountWhereInput {
  return {
    userId: creatorId,
    disconnectedAt: null,
    OR: [
      { campaign: { brandId } },
      { campaignId: null },
      { campaign: { brandId: null } },
    ],
  };
}
