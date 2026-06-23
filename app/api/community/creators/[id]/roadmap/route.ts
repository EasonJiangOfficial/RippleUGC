/**
 * GET /api/community/creators/[id]/roadmap
 *
 * One member's roadmap progress, for the community LEADER's creator-detail page.
 * IDOR-safe: `getMemberRoadmapProgressForLeader` returns null unless [id] is a
 * current member of the acting community (and the roadmap is published).
 */
import { NextResponse } from "next/server";
import { requireCommunityLeader } from "@/lib/community/auth";
import { getMemberRoadmapProgressForLeader } from "@/lib/community/roadmap";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const { id } = await params;
  const progress = await getMemberRoadmapProgressForLeader(communityId!, id);
  return NextResponse.json({ progress });
}
