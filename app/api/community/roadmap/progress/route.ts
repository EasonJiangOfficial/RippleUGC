/**
 * Leader roadmap progress dashboard (leader only).
 *  - GET /api/community/roadmap/progress
 *    → { roadmap, steps, members:[{ name, counts, pct, cells:[{stepId,status}] }] }
 *
 * Each member's step status is computed from THEIR join date.
 */
import { NextResponse } from "next/server";
import { requireOrgLeader } from "@/lib/community/auth";
import { refuseHiddenStaffRoadmap } from "@/lib/org/staff-nav-access";
import { getLeaderRoadmapProgress } from "@/lib/community/roadmap";

export async function GET() {
  const { orgId, userId, roadmapEnabled, error } = await requireOrgLeader();
  if (error) return error;
  if (!roadmapEnabled) {
    return NextResponse.json({ error: "roadmap_disabled" }, { status: 404 });
  }
  // Team members tab, per-role Roadmap. requireOrgLeader admits VA and
  // EDITOR seats, so this is the only SERVER-side gate on the leader roadmap
  // API; the layout redirect is client-side and fails OPEN on a read error.
  const staffHidden = await refuseHiddenStaffRoadmap(orgId!, userId!);
  if (staffHidden) return staffHidden;
  const progress = await getLeaderRoadmapProgress(orgId!);
  return NextResponse.json({ progress });
}
