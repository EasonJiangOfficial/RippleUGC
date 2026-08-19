/**
 * Member view of a community's PUBLISHED recorded-calls tree.
 *  - GET /api/community/member/recorded-calls?communityId=<id>
 *
 * Same Course tables as /member/course, filtered by kind=RECORDED_CALLS.
 * Write wall matches Course: requireCommunityMember + master member block.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireCommunityMember } from "@/lib/community/member-access";
import { getPublishedCoursesForMember } from "@/lib/community/courses";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";

export async function GET(req: NextRequest) {
  const communityId = new URL(req.url).searchParams.get("communityId");
  if (!communityId) {
    return NextResponse.json({ error: "communityId is required" }, { status: 400 });
  }

  const { memberId, error } = await requireCommunityMember(communityId, {
    block: "recorded-calls",
  });
  if (error) return error;

  // Org-wide MASTER gate, keyed on "recorded-calls" — outranks the member block
  // above, and is the exact mirror of what /member/course does with "course".
  // It was missing here, so switching Recorded calls off left this route
  // answering.
  const disabled = await refuseHiddenNavFeature(communityId, memberId!, "recorded-calls");
  if (disabled) return disabled;

  const courses = await getPublishedCoursesForMember(
    communityId,
    memberId,
    "RECORDED_CALLS",
  );
  return NextResponse.json({ courses });
}
