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
 * BRAND-ONLY: requireBrandSession also passes for a COMMUNITY org (it is
 * role=BRAND too), so the org sub-type is re-verified from the DB here — the
 * JWT `orgType` may be stale — and a COMMUNITY org is rejected with 403. A
 * metrics-only community org must never read or mutate creator matches
 * (mirrors app/api/brand/top-videos and app/api/brand/creators/[id]).
 *
 * Membership failure is a 404 — not a 403 — so a brand probing foreign
 * creator ids cannot distinguish "exists but not mine" from "doesn't exist"
 * (mirrors app/api/brand/posts/_guard.ts; deliberate divergence from the
 * older /api/brand/creators/[id]/videos route's 403).
 *
 * Ownership note (documented decision): UnifiedVideo groups and
 * MatchExclusion rows are CREATOR-owned data. Brand mutations therefore
 * always write groups with userId = the creator's id and exclusions keyed to
 * the creator's userId — the auto-matcher pipeline runs per-creator and only
 * honors exclusions stored under that creator's id.
 */
import { prisma } from "@/lib/prisma";
import { getOrCreateBrandCampaign } from "@/lib/brand-campaign";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";

export interface MatchingGuardOk {
  ok: true;
  /** The brand's single UGC campaign id — the only campaign in scope. */
  campaignId: string;
}

export interface MatchingGuardFail {
  ok: false;
  status: 403 | 404;
  message: string;
}

export type MatchingGuardResult = MatchingGuardOk | MatchingGuardFail;

export async function guardBrandMatchingCreator(
  brandId: string,
  creatorId: string,
): Promise<MatchingGuardResult> {
  // Brand-ONLY: a COMMUNITY org also passes requireBrandSession (role=BRAND),
  // so re-verify the org sub-type from the DB (the JWT orgType may be stale)
  // and reject it BEFORE any creator/membership lookup. 403 — same code the
  // other brand-only routes use — reveals nothing about the creator id.
  const org = await prisma.user.findUnique({
    where: { id: brandId },
    select: { orgType: true },
  });
  if (org?.orgType === COMMUNITY_ORG_TYPE) {
    return {
      ok: false,
      status: 403,
      message: "Use the community endpoint for community organizations",
    };
  }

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
