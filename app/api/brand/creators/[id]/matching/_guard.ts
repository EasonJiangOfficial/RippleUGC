/**
 * Brand-side video-matching guard — shared by every route in the
 * /api/brand/creators/[id]/matching family.
 *
 * A brand (owner or team manager via requireBrandSession) may only read or
 * manage the UnifiedVideo groups of a creator who is a current
 * BrandMembership member of THAT brand, and only for posts that live on the
 * brand's single UGC campaign (getOrCreateBrandCampaign). This is the same
 * boundary guardBrandPost enforces for the per-post match/exclude routes.
 *
 * Failure is a 404 — not a 403 — so a brand probing foreign creator ids
 * cannot distinguish "exists but not mine" from "doesn't exist" (mirrors
 * app/api/brand/posts/_guard.ts; deliberate divergence from the older
 * /api/brand/creators/[id]/videos route's 403).
 *
 * Ownership note (documented decision): UnifiedVideo groups and
 * MatchExclusion rows are CREATOR-owned data. Brand mutations therefore
 * always write groups with userId = the creator's id and exclusions keyed to
 * the creator's userId — the auto-matcher pipeline runs per-creator and only
 * honors exclusions stored under that creator's id.
 */
import { prisma } from "@/lib/prisma";
import { getOrCreateBrandCampaign } from "@/lib/brand-campaign";

export interface MatchingGuardOk {
  ok: true;
  /** The brand's single UGC campaign id — the only campaign in scope. */
  campaignId: string;
}

export interface MatchingGuardFail {
  ok: false;
  status: 404;
  message: string;
}

export type MatchingGuardResult = MatchingGuardOk | MatchingGuardFail;

export async function guardBrandMatchingCreator(
  brandId: string,
  creatorId: string,
): Promise<MatchingGuardResult> {
  // The creator must currently be a member of this brand's program. A
  // removed creator's groups become invisible/immutable to the brand even
  // though the underlying rows still exist (they're the creator's data).
  const membership = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId, creatorId } },
    select: { id: true },
  });
  if (!membership) {
    return { ok: false, status: 404, message: "Creator not found" };
  }

  const campaign = await getOrCreateBrandCampaign(brandId);
  return { ok: true, campaignId: campaign.id };
}
