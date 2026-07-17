/**
 * Member-access guard for community course/roadmap routes.
 *
 * Resolves the ACTING member (via resolveActingUserId, so a leader "viewing as"
 * a member resolves to that member) and verifies a live BrandMembership to the
 * community. Returns the member id + their joinedAt (the anchor for
 * roadmap due dates). A leader hitting a member route as themselves is NOT a
 * member of their own community → 403 (they use the leader routes).
 *
 * IMPERSONATION SCOPE (TENANT-BOUND / auth seam): under "View as" the acting id
 * is the impersonated member M, so a BrandMembership check alone would let a
 * leader unlock the course/roadmap of ANY community M belongs to — including one
 * owned by a DIFFERENT org. So access is additionally bound to the CLAIM ORG the
 * session controls (`scopeOrgId`): the requested community must BE that org.
 * scopeOrgId is resolved inside resolveActingUserId, so every consumer of this
 * guard is covered with no signature change. No-op off-impersonation.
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

  // Impersonation scope: a leader "viewing as" M may only reach the community the
  // "View as" session is bound to (`scopeOrgId`), never every community M belongs
  // to. Fail closed with the same 403 as a non-member. No-op off-impersonation.
  if (acting.impersonating && communityId !== acting.scopeOrgId) {
    return {
      memberId: null,
      joinedAt: null,
      error: NextResponse.json(
        { error: "You are not a member of this community" },
        { status: 403 },
      ),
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
