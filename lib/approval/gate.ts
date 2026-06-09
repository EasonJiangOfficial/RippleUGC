/**
 * Auto Feedback gate — the single source of truth for "does this post need
 * pre-publish brand approval?".
 *
 * Reuses `isBrandSponsoredCampaign` (lib/posts/warmup-gate.ts) so the
 * brand-only rule has exactly ONE definition across the create route, the
 * drive-watch routing, the drive-batch route, and the worker. The rule:
 *
 *   needsApproval  ⇔  isBrandSponsoredCampaign(campaign)   (brand-managed only)
 *                     AND campaign.requireApproval === true (brand force-enable)
 *                     AND campaign.approvalMode !== "NONE"  (a mode is set)
 *
 * Fails CLOSED: `isBrandSponsoredCampaign` returns false unless the campaign's
 * `brand.orgType` is loaded, so EVERY query feeding this gate MUST
 * `select campaign.brand.orgType`. An own campaign (brandId null), a community
 * org, or a query that forgot the orgType select all route to SCHEDULED — a
 * post can NEVER enter approval by accident. This is defense-in-depth: even a
 * stale `approvalMode != NONE` on an own campaign can't hold a post.
 */

import {
  isBrandSponsoredCampaign,
  type BrandSponsoredCampaignInput,
} from "@/lib/posts/warmup-gate";

/** Campaign shape the approval gate needs (brand fields + approval config). */
export interface ApprovalCampaignInput extends BrandSponsoredCampaignInput {
  readonly requireApproval?: boolean | null;
  readonly approvalMode?: string | null;
}

/**
 * True iff a post created into this campaign must be HELD at PENDING_APPROVAL
 * before publishing. See the module docblock for the exact rule.
 *
 * `requireApproval` is the brand's force-enable: when ON, every creator's post
 * is routed through approval (the creator can't opt out). `approvalMode` is the
 * destination (ON_SITE / DISCORD / SLACK); NONE means no approval even if a
 * stale `requireApproval` lingers.
 */
export function postNeedsApproval(
  campaign: ApprovalCampaignInput | null | undefined,
): boolean {
  if (!isBrandSponsoredCampaign(campaign)) return false;
  if (!campaign) return false; // narrowing (isBrandSponsoredCampaign already excludes null)
  return campaign.requireApproval === true && campaign.approvalMode !== "NONE";
}
