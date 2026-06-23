/**
 * GET /api/community/roadmap/overview
 *
 * Aggregate roadmap progress for the leader dashboard (overall completion + who
 * is behind). Leader-only. Returns { overview: null } when no PUBLISHED roadmap.
 */
import { NextResponse } from "next/server";
import { requireCommunityLeader } from "@/lib/community/auth";
import { getCommunityRoadmapOverview } from "@/lib/community/roadmap";

export async function GET() {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const overview = await getCommunityRoadmapOverview(communityId!);
  return NextResponse.json({ overview });
}
