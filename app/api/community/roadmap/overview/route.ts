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
  const { orgId, error } = await requireOrgLeader();
  if (error) return error;
  const overview = await getCommunityRoadmapOverview(orgId!);
  return NextResponse.json({ overview });
}
