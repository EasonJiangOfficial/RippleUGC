/**
 * DELETE /api/brand/creators/[creatorId] — remove a creator from THIS brand's
 * roster.
 *
 * Authorization: `requireBrandSession` resolves the OWNER (role=BRAND,
 * brandId===userId) OR a BrandTeamMember manager and returns the `brandId` they
 * control. Both owners and managers may remove a creator. A non-brand user → 403
 * (propagated). A COMMUNITY org (role=BRAND but orgType="COMMUNITY") must use its
 * own /api/community/creators/[creatorId] route — asserted below.
 *
 * IDOR-safe: the removal is keyed on the session-derived `brandId` (NEVER a
 * request value) via {@link removeCreatorFromOrg}, so an actor can only remove a
 * creator who is a CURRENT member of THEIR OWN brand. A creatorId that is not a
 * member of this brand → 404 "Creator not found" (no existence leak), matching
 * the DELETE /api/brand/invites/[id] convention.
 *
 * Effect (see lib/remove-creator.ts): deletes the BrandMembership row and
 * detaches the creator's ConnectedAccounts attached to this brand's campaign
 * (disconnectedAt set + campaignId nulled) so their views/earnings stop counting
 * — WITHOUT deleting the creator's User/Video/PlatformPost data. Reversible by
 * re-inviting. Idempotent.
 */
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { removeCreatorFromOrg } from "@/lib/remove-creator";

type Params = { params: Promise<{ creatorId: string }> };

export async function DELETE(_req: NextRequest, { params }: Params) {
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;

  // Brand-ONLY: a COMMUNITY org is also role=BRAND. Force it to its own route so
  // the community-leader authorization gate applies (mirrors the impersonate
  // routes' split).
  const org = await prisma.user.findUnique({
    where: { id: brand.brandId },
    select: { orgType: true },
  });
  if (org?.orgType === COMMUNITY_ORG_TYPE) {
    return NextResponse.json(
      { error: "Use the community endpoint for community organizations" },
      { status: 403 },
    );
  }

  const { creatorId } = await params;
  if (!creatorId) {
    return NextResponse.json({ error: "Missing creatorId" }, { status: 400 });
  }

  // The brand entity is never a member of itself; reject removing self/org id.
  if (creatorId === brand.brandId || creatorId === brand.userId) {
    return NextResponse.json(
      { error: "Cannot remove yourself" },
      { status: 400 },
    );
  }

  const result = await removeCreatorFromOrg(brand.brandId, creatorId);

  // Not a member of THIS brand (another org's creator, or already removed) →
  // 404 without leaking whether the user exists elsewhere.
  if (!result.removed) {
    return NextResponse.json(
      { error: "Creator not found in your roster" },
      { status: 404 },
    );
  }

  return NextResponse.json({
    removed: true,
    detachedAccounts: result.detachedAccounts,
  });
}
