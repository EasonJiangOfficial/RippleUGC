/**
 * Community leader authentication.
 *
 * A community leader = an authenticated org-session user (owner OR
 * BrandTeamMember) whose org `orgType === "COMMUNITY"`. The org is resolved
 * via `requireOrgSession("COMMUNITY")`, which for team members considers
 * ONLY memberships of COMMUNITY orgs — so a user who sits on BOTH a brand
 * team and a community team still resolves their community org here
 * (Bugbot: the old delegation to `requireBrandSession`'s single arbitrary
 * row could pick the brand membership and 403 every community API while the
 * community layout admitted them). The org sub-type is then re-asserted
 * from the DB (the token may be stale; this also covers the BRAND-role
 * owner case, which `requireOrgSession` does not sub-type-check). Mirrors
 * the discriminated success/error union shape of lib/brand-auth.ts. See
 * docs/plans/community-feature.md.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireOrgSession } from "@/lib/brand-auth";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/gating";

type TeamRole = "OWNER" | "MANAGER";

export interface CommunityLeaderSuccess {
  userId: string;
  communityId: string;
  communityName: string | null;
  teamRole: TeamRole;
  error: null;
}

export interface CommunityLeaderError {
  userId: null;
  communityId: null;
  communityName: null;
  teamRole: null;
  error: NextResponse;
}

export type CommunityLeaderResult =
  | CommunityLeaderSuccess
  | CommunityLeaderError;

function leaderError(error: NextResponse): CommunityLeaderError {
  return {
    userId: null,
    communityId: null,
    communityName: null,
    teamRole: null,
    error,
  };
}

/**
 * Resolve the acting community-leader org from the current session.
 *
 * - Unauthenticated → 401 (propagated from requireOrgSession).
 * - Authenticated but neither a BRAND-role org nor a member of any
 *   COMMUNITY org → 403 (propagated).
 * - Resolved org whose `orgType !== "COMMUNITY"` (DB truth, covers the
 *   BRAND-role owner case) → 403 "Community access required".
 * - Otherwise → success with the resolved `communityId` (the org user id),
 *   deterministically the OLDEST community membership for multi-community
 *   members.
 */
export async function requireCommunityLeader(): Promise<CommunityLeaderResult> {
  const brand = await requireOrgSession(COMMUNITY_ORG_TYPE);
  if (brand.error) {
    return leaderError(brand.error);
  }

  const org = await prisma.user.findUnique({
    where: { id: brand.brandId },
    select: { orgType: true, brandName: true },
  });

  if (org?.orgType !== COMMUNITY_ORG_TYPE) {
    return leaderError(
      NextResponse.json(
        { error: "Community access required" },
        { status: 403 },
      ),
    );
  }

  return {
    userId: brand.userId,
    communityId: brand.brandId,
    communityName: org.brandName,
    teamRole: brand.teamRole,
    error: null,
  };
}
