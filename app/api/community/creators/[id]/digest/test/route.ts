/**
 * Community leader — send a ONE-OFF test digest to a member's Discord channel
 * right now, so the leader can verify delivery without waiting for the 08:00
 * sweep. IDOR-safe (requireCommunityLeader + membership check). Never stamps the
 * daily idempotency marker or snapshot — it's out of band from the sweep.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireCommunityLeader } from "@/lib/community/auth";
import { sendCreatorDigestNow } from "@/lib/community/discord-digest";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function isMember(brandId: string, creatorId: string): Promise<boolean> {
  const m = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId, creatorId } },
    select: { id: true },
  });
  return !!m;
}

async function postHandler(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const { id } = await params;
  if (!(await isMember(communityId!, id))) {
    return NextResponse.json({ error: "Not a member of this community" }, { status: 404 });
  }

  const result = await sendCreatorDigestNow({ brandId: communityId!, creatorId: id });
  if (!result.ok) {
    return NextResponse.json({ ok: false, reason: result.reason }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}

export const POST = withJsonErrorBoundary("community/creators/[id]/digest/test POST", postHandler);
