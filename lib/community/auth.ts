/**
 * Community leader authentication.
 *
 * A community leader = an authenticated brand-session user (owner OR
 * BrandTeamMember) whose org `orgType === "COMMUNITY"`. We reuse the brand
 * session resolution (`requireBrandSession`) and then assert the org sub-type
 * from the DB (the token's `orgType` may be stale — see lib/auth.ts role
 * re-check notes). Mirrors the discriminated success/error union shape of
 * lib/brand-auth.ts. See docs/plans/community-feature.md.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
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
 * - Unauthenticated → 401 (propagated from requireBrandSession).
 * - Authenticated but not a brand owner/team member → 403 (propagated).
 * - Brand org whose `orgType !== "COMMUNITY"` → 403 "Community access required".
 * - Otherwise → success with the resolved `communityId` (the brand org id).
 */
export async function requireCommunityLeader(): Promise<CommunityLeaderResult> {
  const brand = await requireBrandSession();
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
