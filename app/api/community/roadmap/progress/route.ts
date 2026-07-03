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
  const { orgId, error } = await requireOrgLeader();
  if (error) return error;
  const progress = await getLeaderRoadmapProgress(orgId!);
  return NextResponse.json({ progress });
}
