/**
 * GET /api/brand/creators/[id]/roadmap
 *
 * One member's roadmap progress, for the BRAND leader's creator-detail page —
 * the exact mirror of /api/community/creators/[id]/roadmap, with the guard
 * swapped (the same pattern .../weekly-goals already uses).
 *
 * Roadmap is a SHARED org surface: /brand/roadmap re-exports the community
 * builder and its /api/community/roadmap/* routes are guarded by
 * `requireOrgLeader()`, so a brand org can already publish a roadmap. Only the
 * per-member PROGRESS read was community-gated, which left a brand leader able
 * to build a roadmap but never see who was on track.
 *
 * IDOR-safe: `brandId` comes from the session (never a request value) and
 * `getMemberRoadmapProgressForLeader` returns null unless [id] is a current
 * member of that org (and the roadmap is published).
 */
import { NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { getMemberRoadmapProgressForLeader } from "@/lib/community/roadmap";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;
  const { id } = await params;
  const progress = await getMemberRoadmapProgressForLeader(brandId!, id);
  return NextResponse.json({ progress });
}
