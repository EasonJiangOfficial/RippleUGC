/**
 * Member-access guard for community course/roadmap routes.
 *
 * Resolves the ACTING member (via resolveActingUserId, so a leader "viewing as"
 * a member resolves to that member) and verifies a live BrandMembership to the
 * community. Returns the member id + their joinedAt (the anchor for
 * roadmap due dates). A leader hitting a member route as themselves is NOT a
 * member of their own community → 403 (they use the leader routes).
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { resolveActingUserId } from "@/lib/community/acting-user";

export type CommunityMember =
  | { memberId: string; joinedAt: Date; error: null }
  | { memberId: null; joinedAt: null; error: NextResponse };

export async function requireCommunityMember(
  communityId: string,
): Promise<CommunityMember> {
  const acting = await resolveActingUserId();
  if (acting.error || !acting.actingUserId) {
    return {
      memberId: null,
      joinedAt: null,
      error:
        acting.error ??
        NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }

  const membership = await prisma.brandMembership.findUnique({
    where: {
      brandId_creatorId: { brandId: communityId, creatorId: acting.actingUserId },
    },
    select: { joinedAt: true },
  });
  if (!membership) {
    return {
      memberId: null,
      joinedAt: null,
      error: NextResponse.json(
        { error: "You are not a member of this community" },
        { status: 403 },
      ),
    };
  }

  return { memberId: acting.actingUserId, joinedAt: membership.joinedAt, error: null };
}
