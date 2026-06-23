/**
 * GET /api/community/member/roadmap-summaries
 *
 * The signed-in creator's roadmap progress across every community they belong to
 * that has a PUBLISHED roadmap — powers the creator-dashboard "next-up" card.
 * Session-authed; returns { summaries: [] } when the creator has none.
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { getMemberRoadmapSummaries } from "@/lib/community/roadmap";

export async function GET() {
  const { userId, error } = await requireSession();
  if (error) return error;
  const summaries = await getMemberRoadmapSummaries(userId!);
  return NextResponse.json({ summaries });
}
