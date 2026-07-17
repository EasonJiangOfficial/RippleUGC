/**
 * Member-access guard for community course/roadmap routes.
 *
 * Resolves the ACTING member (via resolveActingUserId, so a leader "viewing as"
 * a member resolves to that member) and verifies a live BrandMembership to the
 * community. Returns the member id + their joinedAt (the anchor for
 * roadmap due dates). A leader hitting a member route as themselves is NOT a
 * member of their own community → 403 (they use the leader routes).
 *
 * This module is ALSO the single home of the impersonation→community
 * reconciliation ({@link reconcileImpersonatedCommunity}) shared by every
 * community-member surface (this guard, the Opportunities guard, and the
 * members-view leaderboard), so the CJ-7 binding lives in exactly ONE place.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { resolveActingUserId } from "@/lib/community/acting-user";

export type CommunityMember =
  | { memberId: string; joinedAt: Date; error: null }
  | { memberId: null; joinedAt: null; error: NextResponse };

/**
 * CJ-7 / panel CV-1 / J2-3: the SINGLE impersonation→community reconciliation
 * predicate. An active impersonation ("view as") is bound to the ONE community
 * the leader controls (`acting.leaderId`); a leader of A viewing a member M who
 * is ALSO shared with community B must NEVER reach B's surfaces through it. TRUE
 * when the impersonation is bound to a DIFFERENT community than the one accessed.
 * A non-impersonated caller is never reconciled (their own membership is the
 * boundary). Route handlers wrap this in {@link reconcileImpersonatedCommunity}
 * (→ 404 NextResponse); SSR pages call it directly then `notFound()`.
 */
export function isImpersonationCommunityMismatch(
  acting: { impersonating: boolean; leaderId: string | null },
  communityId: string,
): boolean {
  return acting.impersonating && acting.leaderId !== communityId;
}

/**
 * Route-handler wrapper around {@link isImpersonationCommunityMismatch}: returns
 * a 404 "Community not found" response to short-circuit on (so B's org, branding,
 * and flags are never revealed), or null to proceed. Called by every
 * community-member surface BEFORE any target-community query.
 */
export function reconcileImpersonatedCommunity(
  acting: { impersonating: boolean; leaderId: string | null },
  communityId: string,
): NextResponse | null {
  if (isImpersonationCommunityMismatch(acting, communityId)) {
    return NextResponse.json({ error: "Community not found" }, { status: 404 });
  }
  return null;
}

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

  // J2-3: reconcile the impersonation binding BEFORE any target-community query
  // (course/roadmap/lesson member routes all flow through here).
  const mismatch = reconcileImpersonatedCommunity(acting, communityId);
  if (mismatch) {
    return { memberId: null, joinedAt: null, error: mismatch };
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
