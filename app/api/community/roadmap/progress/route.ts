/**
 * Leader roadmap progress dashboard (leader only).
 *  - GET /api/community/roadmap/progress
 *    → { roadmap, steps, members:[{ name, counts, pct, cells:[{stepId,status}] }] }
 *
 * Each member's step status is computed from THEIR join date.
 */
import { NextResponse } from "next/server";
import { requireOrgLeader } from "@/lib/community/auth";
import { getLeaderRoadmapProgress } from "@/lib/community/roadmap";

export async function GET() {
  const { orgId, roadmapEnabled, error } = await requireOrgLeader();
  if (error) return error;
  if (!roadmapEnabled) {
    return NextResponse.json({ error: "roadmap_disabled" }, { status: 404 });
  }
  const progress = await getLeaderRoadmapProgress(orgId!);
  return NextResponse.json({ progress });
}
