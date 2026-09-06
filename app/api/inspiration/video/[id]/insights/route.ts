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
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import {
  EFFECTIVE_PLAN_SELECT,
  isInspirationEligible,
  type EffectivePlanUser,
} from "@/lib/plan-entitlement";
import { userHoldsEditorSeat } from "@/lib/editor/auth";
import {
  getVideoInsights,
  type VideoInsightsSource,
} from "@/lib/inspiration/video-insights";

/**
 * ═══ PRO/MAX **OR** AN EDITOR SEAT ══════════════════════════════════════════
 * The plan gate landed on 2026-09-03 to close a real hole (a LITE creator
 * holding a corpus row id could read its insights). It also broke a flow that
 * the EDGE still believes is open: middleware.ts:325-339 exempts exactly this
 * GET from the editor/VA confinement, in its own words because "without this
 * the editor marketplace cannot show the one thing a claim decision rests on".
 * An editor is org STAFF — their own account is LITE and they cannot buy a
 * plan — so a plan-only gate answered the exemption with "This is a Pro
 * feature. Upgrade to access it.", an upsell aimed at a creator, shown to
 * staff, on the reference video a claim decision rests on.
 *
 * So the audience is the union, not the plan alone. Nothing paid leaks by
 * widening it: an editor-seat holder was ALREADY handed this exact video as
 * the brief for a job, and the response is read-only public platform metadata.
 *
 * ⚠️ A seat is a seat, wherever it is. `userHoldsEditorSeat` is true for any
 * account holding an EDITOR/HEAD_EDITOR `BrandTeamMember` row, including a LITE
 * creator who also staffs an org — that account regains insights. That is the
 * intended reading: the org granted them staff standing.
 *
 * ⚠️ THE SIBLING `.../play` ROUTE STILL REFUSES THEM. It carries the same plan
 * gate and is exempted by the same middleware block, so the editor can now read
 * the details panel but still cannot press play. Fixing it needs the same union
 * there — out of this lane's file ownership.
 */
async function requireInsightsAudience(): Promise<{
  error: NextResponse | null;
}> {
  const { userId, error } = await requireSession();
  if (error) return { error };

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: EFFECTIVE_PLAN_SELECT,
  });
  if (!user) {
    return { error: NextResponse.json({ error: "User not found" }, { status: 404 }) };
  }
  if (isInspirationEligible(user as EffectivePlanUser)) return { error: null };

  // Fails closed to `false` on a DB blip — see lib/editor/auth.ts.
  if (await userHoldsEditorSeat(userId!)) return { error: null };

  return {
    error: NextResponse.json(
      { error: "This is a Pro feature. Upgrade to access it." },
      { status: 403 },
    ),
  };
}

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
  const { error } = await requireInsightsAudience();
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
