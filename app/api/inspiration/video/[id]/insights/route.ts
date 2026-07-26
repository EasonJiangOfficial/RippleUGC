/**
 * GET /api/inspiration/video/[id]/insights?source=<PUBLIC_CREATOR_VIDEO|TRENDING_FORMAT_EXAMPLE|TREND_VIDEO>
 *
 * Feeds VideoInsightsPanel — the side panel beside the video in
 * VideoPreviewSlideout (Popular Creators / Trending Formats) AND, as of the
 * TREND_VIDEO source, AddToPlannerSlideout (Trending Now / InspirationCard).
 * Fetched lazily when the slide-out OPENS for a given video (see
 * VideoInsightsPanel.tsx), never eagerly for the whole grid — this is exactly
 * the kind of data that's only ever looked at for the one tile someone
 * clicked.
 *
 * Session-gated, not Pro-gated — same reasoning as the sibling
 * /video/[id]/play and /thumbnail routes (see those modules' doc comments):
 * this is read access to inspiration content already listed behind the
 * Pro-gated /popular-creators and /trending-formats endpoints, so a second
 * paid-plan gate here would be redundant.
 *
 * Returns ONLY what VideoInsightsPanel renders — see lib/inspiration/
 * video-insights.ts's module doc for the full field-by-field availability
 * audit (production coverage numbers included) and why several fields are
 * always null for one or both sources, never a fabricated placeholder.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import {
  getVideoInsights,
  type VideoInsightsSource,
} from "@/lib/inspiration/video-insights";

function parseSource(raw: string | null): VideoInsightsSource | null {
  if (raw === "PUBLIC_CREATOR_VIDEO") return "PUBLIC_CREATOR_VIDEO";
  if (raw === "TRENDING_FORMAT_EXAMPLE") return "TRENDING_FORMAT_EXAMPLE";
  if (raw === "TREND_VIDEO") return "TREND_VIDEO";
  return null;
}

type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const { error } = await requireSession();
  if (error) return error;

  const { id } = await params;
  const source = parseSource(req.nextUrl.searchParams.get("source"));
  if (!source) {
    return NextResponse.json(
      { error: "Missing or invalid source" },
      { status: 400 },
    );
  }

  const insights = await getVideoInsights(id, source);
  if (!insights) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return NextResponse.json(insights);
}
