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
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";

export async function GET(req: NextRequest) {
  const communityId = new URL(req.url).searchParams.get("communityId");
  if (!communityId) {
    return NextResponse.json({ error: "communityId is required" }, { status: 400 });
  }

  // BLOCK GATE (owner, 2026-08-08): the manager may switch the Course block off
  // for members entirely. That is a "master"-kind toggle — the tab goes AND this
  // route stops answering (404 `course_hidden`), so a hidden course tree is
  // never fetchable by a member who kept the URL. Their own authoring surface
  // (/community/course) is untouched. See lib/org/member-blocks.ts.
  const { memberId, error } = await requireCommunityMember(communityId, {
    block: "course",
    // The Ripple editor-training course lives on the platform org; approved
    // editors are its members. No-op for every other org id.
    allowPlatformEditor: true,
  });
  if (error) return error;

  // Org-wide MASTER gate — outranks the member block above.
  const disabled = await refuseHiddenNavFeature(communityId, memberId!, "course");
  if (disabled) return disabled;

  const courses = await getPublishedCoursesForMember(communityId, memberId);
  return NextResponse.json({ courses });
}
