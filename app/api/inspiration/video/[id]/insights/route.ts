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
 * ⬅️ NOW `requireInspirationUser()` (2026-09-03), WAS SESSION-ONLY. The old
 * reasoning — shared with the sibling /video/[id]/play route — was that this
 * is read access to content already listed behind endpoints every SOLD tier
 * could reach, so a second paid-plan gate added nothing. Today the listing
 * endpoints stopped admitting LITE (owner: *"limit the inspiration page to pro
 * and max plan no lite"* / *"also adjust the gating"*), so "already listed to
 * this caller" is no longer true and the session-only gate became the hole:
 * a LITE account holding any corpus row id could still read its insights.
 *
 * Returns ONLY what VideoInsightsPanel renders — see lib/inspiration/
 * video-insights.ts's module doc for the full field-by-field availability
 * audit (production coverage numbers included) and why several fields are
 * always null for one or both sources, never a fabricated placeholder.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireInspirationUser } from "@/lib/plan";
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
  // ⬅️ WAS `requireSession()` (2026-09-03). Insights are inspiration-corpus
  // rows, and the corpus stopped being open to every sold tier today (owner:
  // *"limit the inspiration page to pro and max plan no lite"*). A
  // session-only gate here would have left LITE a working read path into the
  // library the page above it now refuses to render.
  const { error } = await requireInspirationUser();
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
