/**
 * POST /api/community/invites/regenerate-code
 *
 * Rotates the invite code on the community's single program campaign — the
 * community counterpart to /api/brand/campaign/regenerate-code. The old code
 * (and the /invite/{code} link built from it) is invalidated immediately.
 *
 * Guarded by `requireCommunityLeader()` and scoped to the resolved
 * `communityId` (the brand org's user id), so a leader can only rotate their
 * own community's code.
 */
import { NextRequest, NextResponse } from "next/server";
import { createId } from "@paralleldrive/cuid2";
import { prisma } from "@/lib/prisma";
import { requireCommunityLeader } from "@/lib/community/auth";
import { getOrCreateBrandCampaign } from "@/lib/brand-campaign";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function postHandler(_req: NextRequest) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;

  const campaign = await getOrCreateBrandCampaign(communityId);
  const inviteCode = createId().slice(0, 8).toUpperCase();

  const updated = await prisma.campaign.update({
    where: { id: campaign.id },
    data: { inviteCode },
    select: { id: true, inviteCode: true },
  });

  return NextResponse.json(updated);
}

export const POST = withJsonErrorBoundary("community/invites/regenerate-code POST", postHandler);
