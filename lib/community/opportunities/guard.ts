/**
 * lib/community/opportunities/guard.ts — the HARDENED member guard for the
 * Community Opportunities MEMBER routes (plan §3.0 / §3.2, F4 / F11).
 *
 * `requireCommunityMemberForOpportunities(communityId)` verifies, in ONE guard
 * ordered so a non-member NEVER learns the feature-flag state:
 *
 *   1. resolveActingUserId() → 401 if none (impersonation-aware).
 *   2. the org exists AND `role === "BRAND"` AND `orgType === "COMMUNITY"`
 *      (BOTH independent fields — F11: not orgType alone) → else 404
 *      "Community not found".
 *   3. a live BrandMembership for the acting user → else 403 "not a member".
 *      Checked BEFORE the flag, so a non-member is rejected without learning it.
 *   4. `opportunitiesEnabled` → else 404 `opportunities_disabled`.
 *   5. → { memberId, communityId, opportunitiesEnabled: true, error: null }.
 *
 * This is a DISTINCT, hardened guard added ALONGSIDE the shared
 * `requireCommunityMember` (lib/community/member-access.ts, used by
 * course/roadmap) — that one is deliberately left untouched; its missing
 * role/orgType check is a pre-existing defense-in-depth gap (plan §11), not on
 * the opportunity paths.
 *
 * NOTE: this guard's membership read is a FAST reject only. On member WRITE
 * paths the AUTHORITATIVE membership check is the FOR UPDATE re-read in
 * lock-order step 2 (lib/community/opportunities/lock-order.ts), which serializes
 * against roster removal.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { resolveActingUserId } from "@/lib/community/acting-user";
import { reconcileImpersonatedCommunity } from "@/lib/community/member-access";
import { resolveStudentView } from "@/lib/community/student-view";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/gating";

export type CommunityOpportunityMemberSuccess = {
  memberId: string;
  communityId: string;
  opportunitiesEnabled: true;
  error: null;
};

export type CommunityOpportunityMemberError = {
  memberId: null;
  communityId: null;
  opportunitiesEnabled: false;
  error: NextResponse;
};

export type CommunityOpportunityMemberResult =
  | CommunityOpportunityMemberSuccess
  | CommunityOpportunityMemberError;

function memberError(error: NextResponse): CommunityOpportunityMemberError {
  return {
    memberId: null,
    communityId: null,
    opportunitiesEnabled: false,
    error,
  };
}

/**
 * Resolve + authorize the acting community MEMBER for an Opportunities route.
 * `communityId` is bound by the caller (the PATH param) BEFORE any lookup — a
 * client never supplies a member's community indirectly.
 */
export async function requireCommunityMemberForOpportunities(
  communityId: string,
): Promise<CommunityOpportunityMemberResult> {
  // 1. Impersonation-aware acting user (401 if unauthenticated).
  const acting = await resolveActingUserId();
  if (acting.error || !acting.actingUserId) {
    return memberError(
      acting.error ??
        NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    );
  }
  const memberId = acting.actingUserId;

  // 1b. J2-3 (was CJ-7): reconcile the impersonation binding via the ONE shared
  // guard (lib/community/member-access) BEFORE any org/membership lookup — a
  // leader of A "viewing as" a member shared with B cannot reach B's member
  // Opportunities surface. 404 (never reveal the org, its branding, or the flag).
  const mismatch = reconcileImpersonatedCommunity(acting, communityId);
  if (mismatch) {
    return memberError(mismatch);
  }

  // 2. The org must exist AND be a role=BRAND, orgType=COMMUNITY org. Both are
  //    independent fields (F11): a role!=BRAND org, an orgType!=COMMUNITY org, or
  //    a missing row all → 404 (never reveal the flag or membership beyond this).
  const org = await prisma.user.findUnique({
    where: { id: communityId },
    select: { role: true, orgType: true, opportunitiesEnabled: true },
  });
  if (!org || org.role !== "BRAND" || org.orgType !== COMMUNITY_ORG_TYPE) {
    return memberError(
      NextResponse.json({ error: "Community not found" }, { status: 404 }),
    );
  }

  // 3. Live membership. Checked BEFORE the flag so a non-member never learns
  //    whether the community has opportunities enabled.
  const membership = await prisma.brandMembership.findUnique({
    where: {
      brandId_creatorId: { brandId: communityId, creatorId: memberId },
    },
    select: { creatorId: true },
  });
  if (!membership) {
    // "Student view": the one narrow exception to the 403 — a live, explicitly
    // entered, read-only preview held by the LIVE session user for THIS
    // community, which they own or staff. Pinned to `acting.sessionUserId` (the
    // REAL logged-in user) and skipped under an impersonation. The member id
    // stays the VIEWER's own, so this reads the viewer's own opportunity
    // applications (none) — never another member's. No cookie ⇒ no-op ⇒ the 403
    // below fires exactly as before. See lib/community/student-view.ts.
    const preview = acting.impersonating
      ? { active: false as const }
      : await resolveStudentView(communityId, acting.sessionUserId);
    if (!preview.active) {
      return memberError(
        NextResponse.json(
          { error: "You are not a member of this community" },
          { status: 403 },
        ),
      );
    }
  }

  // 4. Feature flag (only members reach this branch).
  if (org.opportunitiesEnabled === false) {
    return memberError(
      NextResponse.json({ error: "opportunities_disabled" }, { status: 404 }),
    );
  }

  // 5. Verified member context.
  return {
    memberId,
    communityId,
    opportunitiesEnabled: true,
    error: null,
  };
}
