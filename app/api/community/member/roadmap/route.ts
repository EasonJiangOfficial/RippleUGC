/**
 * Member view of a community's PUBLISHED roadmap: each step with its due date
 * (derived from the member's join date), week, completion state, and status.
 *  - GET /api/community/member/roadmap?communityId=<id>
 *
 * Membership-checked. Returns { roadmap: null } when no published roadmap exists.
 *
 * `allowPlatformEditor: true` (owner, editor roadmap): a no-op for every
 * customer org — see `requireCommunityMember`'s doc comment — that admits an
 * approved, active Ripple editor as a "member" of THE PLATFORM ORG only, so
 * /editor/roadmap can reuse this exact route.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireCommunityMember } from "@/lib/community/member-access";
import { getMemberRoadmapView } from "@/lib/community/roadmap";

export async function GET(req: NextRequest) {
  const communityId = new URL(req.url).searchParams.get("communityId");
  if (!communityId) {
    return NextResponse.json({ error: "communityId is required" }, { status: 400 });
  }

  const { memberId, joinedAt, error } = await requireCommunityMember(
    communityId,
    { allowPlatformEditor: true, memberDashboard: "roadmap" },
  );
  if (error) return error;

  const roadmap = await getMemberRoadmapView(communityId, memberId, joinedAt);
  return NextResponse.json({ roadmap });
}
