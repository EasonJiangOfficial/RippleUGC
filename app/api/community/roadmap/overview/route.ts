/**
 * GET /api/community/roadmap/overview
 *
 * Aggregate roadmap progress for the leader dashboard (overall completion + who
 * is behind). Leader-only. Returns { overview: null } when no PUBLISHED roadmap.
 */
import { NextResponse } from "next/server";
import { requireOrgLeader } from "@/lib/community/auth";
import { getCommunityRoadmapOverview } from "@/lib/community/roadmap";

export async function GET() {
  const { orgId, roadmapEnabled, error } = await requireOrgLeader();
  if (error) return error;
  // Disabled → same shape as "no published roadmap" so the widget
  // (CommunityRoadmapOverview) self-hides exactly as it already does for a
  // 403/non-ok response — no client change needed.
  if (!roadmapEnabled) {
    return NextResponse.json({ error: "roadmap_disabled" }, { status: 404 });
  }
  const overview = await getCommunityRoadmapOverview(orgId!);
  return NextResponse.json({ overview });
}
