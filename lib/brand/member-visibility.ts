/**
 * The MEMBER-VISIBILITY account scope for brand-side per-creator surfaces
 * (owner-approved rule, mirrors GET /api/brand/creators/[id]/videos payable
 * display for campaign-attached accounts):
 *
 *  - accounts attached to THIS brand's campaigns (the payable, canonical
 *    lens), PLUS
 *  - the member's PERSONAL-campaign accounts (campaign.brandId IS NULL) —
 *    visible as DISPLAY data when they are still attached to a campaign;
 *  - EXCLUDED, hard privacy line (#244): accounts attached to ANOTHER
 *    brand's campaign (campaign.brandId set and not this brand) can never
 *    match any clause — another brand's content is excluded STRUCTURALLY,
 *    not by filtering.
 *  - EXCLUDED: `campaignId: null` orphans (e.g. PFM-synced socials never
 *    assigned to a campaign, or detached without soft-disconnect). Owner
 *    2026-07-28: creator-page Top Videos / Latest Posts must not surface
 *    vids from past / unattached accounts — only currently campaign-
 *    attached live accounts (`disconnectedAt: null`).
 *
 * `disconnectedAt: null` matches the canonical brand lens everywhere
 * (lib/brand/overview.ts, worker/creator-trend-alerts.ts) — a disconnected
 * account's old videos neither count nor display.
 *
 * Used by the brand creator-detail METRICS routes (GET /api/brand/creators/
 * [id], .../cadence, .../latest-posts) so their KPIs/charts/top-videos
 * aggregate the SAME post set. The ledger route itself keeps its two
 * SEPARATE queries (payable vs display-only) because pay math may only
 * ever run on the brand-campaign-scoped posts.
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
      { campaign: { brandId: null } },
    ],
  };
}
