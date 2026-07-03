/**
 * Member view of a community's PUBLISHED course tree.
 *  - GET /api/community/member/course?communityId=<id>
 *
 * Membership-checked (requireCommunityMember). Video paths are stripped — the
 * member gets a signed URL from the play route instead (only a `hasVideo` flag).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireCommunityMember } from "@/lib/community/member-access";
import { getPublishedCoursesForMember } from "@/lib/community/courses";

export async function GET(req: NextRequest) {
  const communityId = new URL(req.url).searchParams.get("communityId");
  if (!communityId) {
    return NextResponse.json({ error: "communityId is required" }, { status: 400 });
  }

  const { memberId, error } = await requireCommunityMember(communityId);
  if (error) return error;

  const courses = await getPublishedCoursesForMember(communityId, memberId);
  return NextResponse.json({ courses });
}
