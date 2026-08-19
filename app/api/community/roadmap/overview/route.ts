/**
 * GET /api/community/roadmap/overview
 *
 * Aggregate roadmap progress for the leader dashboard (overall completion + who
 * is behind). Leader-only. Returns { overview: null } when no PUBLISHED roadmap.
 */
import { NextResponse } from "next/server";
import { requireOrgLeader } from "@/lib/community/auth";
import { refuseHiddenStaffRoadmap } from "@/lib/org/staff-nav-access";
import { getCommunityRoadmapOverview } from "@/lib/community/roadmap";

export async function GET() {
  const { orgId, userId, roadmapEnabled, error } = await requireOrgLeader();
  if (error) return error;
  // Disabled → same shape as "no published roadmap" so the widget
  // (CommunityRoadmapOverview) self-hides exactly as it already does for a
  // 403/non-ok response — no client change needed.
  if (!roadmapEnabled) {
    return NextResponse.json({ error: "roadmap_disabled" }, { status: 404 });
  }
  // Team members tab, per-role Roadmap. This is the only SERVER-side gate on
  // the leader roadmap API; the layout redirect is client-side and fails OPEN
  // on a read error. (Confined staff seats never reach here at all: roadmap
  // does not opt into `allowStaff` — see lib/org/staff-content-access.ts.)
  const staffHidden = await refuseHiddenStaffRoadmap(orgId!, userId!);
  if (staffHidden) return staffHidden;
  const overview = await getCommunityRoadmapOverview(orgId!);
  return NextResponse.json({ overview });
}
