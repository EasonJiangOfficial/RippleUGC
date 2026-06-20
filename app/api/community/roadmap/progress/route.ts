/**
 * Leader roadmap progress dashboard (leader only).
 *  - GET /api/community/roadmap/progress
 *    → { roadmap, steps, members:[{ name, counts, pct, cells:[{stepId,status}] }] }
 *
 * Each member's step status is computed from THEIR join date.
 */
import { NextResponse } from "next/server";
import { requireCommunityLeader } from "@/lib/community/auth";
import { getLeaderRoadmapProgress } from "@/lib/community/roadmap";

export async function GET() {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const progress = await getLeaderRoadmapProgress(communityId!);
  return NextResponse.json({ progress });
}
