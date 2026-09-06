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
 * ⬅️ THE AUDIENCE IS PRO/MAX **OR** AN EDITOR SEAT. Session-only until
 * 2026-09-03: the reasoning — shared with the sibling /video/[id]/play route —
 * was that this is read access to content already listed behind endpoints every
 * SOLD tier could reach. The listing endpoints then stopped admitting LITE
 * (owner: *"limit the inspiration page to pro and max plan no lite"* / *"also
 * adjust the gating"*), so the session-only gate became a hole: a LITE account
 * holding any corpus row id could still read its insights. Closing it with a
 * plan-only gate opened a different one — it 403'd the confined EDITOR the edge
 * exempts precisely so the marketplace can show this. See
 * `requireInsightsAudience` below.
 *
 * Returns ONLY what VideoInsightsPanel renders — see lib/inspiration/
 * video-insights.ts's module doc for the full field-by-field availability
 * audit (production coverage numbers included) and why several fields are
 * always null for one or both sources, never a fabricated placeholder.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireReferenceVideoViewer } from "@/lib/inspiration/reference-video-access";
import {
  getVideoInsights,
  type VideoInsightsSource,
} from "@/lib/inspiration/video-insights";

/**
 * ⛳ THE AUDIENCE PREDICATE MOVED OUT (2026-09-06), unchanged in behaviour.
 *
 * It lived here as `requireInsightsAudience`, and its own closing note said the
 * sibling `.../play` route still refused the same editors and needed "the same
 * union there". Two copies of one rule is how they drift, so it is now
 * `requireReferenceVideoViewer` in `lib/inspiration/reference-video-access.ts`
 * and BOTH routes call it. That module carries the full reasoning and the
 * measured 403.
 */
function parseSource(raw: string | null): VideoInsightsSource | null {
  if (raw === "PUBLIC_CREATOR_VIDEO") return "PUBLIC_CREATOR_VIDEO";
  if (raw === "TRENDING_FORMAT_EXAMPLE") return "TRENDING_FORMAT_EXAMPLE";
  if (raw === "TREND_VIDEO") return "TREND_VIDEO";
  return null;
}

type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  // Session-only until 2026-09-03 (owner: *"limit the inspiration page to pro
  // and max plan no lite"*), plan-only for one day after that. Now the union of
  // the two audiences that legitimately read this — see
  // `requireInsightsAudience` above for why a plan-only gate broke the editor
  // marketplace's reference video.
  const { error } = await requireReferenceVideoViewer();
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
