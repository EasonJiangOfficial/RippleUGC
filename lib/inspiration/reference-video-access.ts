/**
 * WHO MAY OPEN A REFERENCE VIDEO — a Pro/Max creator, OR a staff seat.
 *
 * ═══ THIS IS AN EXTRACTION, NOT A NEW IDEA (2026-09-06) ════════════════════
 * `app/api/inspiration/video/[id]/insights/route.ts` already worked this out
 * and implemented it locally as `requireInsightsAudience`, ending with:
 * *"⚠️ THE SIBLING `.../play` ROUTE STILL REFUSES THEM … Fixing it needs the
 * same union there — out of this lane's file ownership."* This is that union,
 * moved somewhere both routes can reach so there is one predicate rather than
 * two that drift.
 *
 * ═══ THE BUG ══════════════════════════════════════════════════════════════
 * `middleware.ts` opens exactly three GETs through the editor/VA confinement —
 * `.../insights`, `.../play` and `/api/thumbnail` — and justifies it in its own
 * words: they are *"`requireSession()`-gated, NOT plan-gated, so nothing paid
 * leaks … Without this the editor marketplace cannot show the one thing a claim
 * decision rests on."*
 *
 * That stopped being true on 2026-09-03, when both routes moved to a plan gate
 * on the owner's ruling *"limit the inspiration page to pro and max plan no
 * lite"*. An editor is org STAFF: their own account is LITE and they cannot buy
 * a plan, so the exemption went INERT — the edge let the request through and
 * the route refused it. Measured on the QA lane as a genuinely confined EDITOR
 * seat:
 *
 *   GET /api/inspiration/video/<id>/play?probe=1
 *     -> 403 {"error":"This is a Pro feature. Upgrade to access it."}
 *   GET /api/thumbnail  -> reaches the handler
 *
 * So the marketplace card rendered its thumbnail and the play failed, and the
 * editor was shown a CREATOR upsell for a plan staff cannot buy, on the one
 * asset a claim decision rests on.
 *
 * ═══ WHY NOT WIDEN `requireInspirationUser` ════════════════════════════════
 * It fronts ~14 inspiration routes — the library listing, search, niches,
 * trending, transcription. Teaching IT about staff seats would hand editors the
 * whole library, which is precisely what the owner's ruling closed. The
 * requirement is narrower than the guard: these two routes serve a REFERENCE
 * VIDEO to someone deciding whether to take a job.
 *
 * ⚠️ AND IT IS NOT A WIDENING OF WHAT SHIPPED. Before 2026-09-03 both routes
 * admitted ANY signed-in session. This admits Pro/Max creators plus staff
 * seats — strictly narrower than that, and strictly wider than the accidental
 * state in which the marketplace could not function. Nothing paid leaks: an
 * editor-seat holder was ALREADY handed this exact video as the brief for a
 * job, and the response is read-only public platform metadata.
 *
 * ⚠️ A seat is a seat, wherever it is. `userHoldsEditorSeat` is true for any
 * account holding an EDITOR/HEAD_EDITOR `BrandTeamMember` row, including a LITE
 * creator who also staffs an org — that account regains access. That is the
 * intended reading: the org granted them staff standing.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import {
  EFFECTIVE_PLAN_SELECT,
  effectivePlan,
  type EffectivePlanUser,
} from "@/lib/plan-entitlement";
import { hasInspirationAccess } from "@/lib/inspiration/ugm-access";
import { userHoldsEditorSeat } from "@/lib/editor/auth";

/**
 * Pro/Max creator, or a staff seat.
 *
 * Returns `userId` on success as well as on the plan path, because `.../play`
 * needs it for its two rate-limit buckets — a caller admitted by the staff arm
 * must be rate-limited the same as one admitted by the plan arm, or the staff
 * door becomes the cheap way to drive a paid re-scrape.
 *
 * FAILS CLOSED: `userHoldsEditorSeat` catches its own DB error and returns
 * false, so a blip refuses rather than admits.
 */
export async function requireReferenceVideoViewer(): Promise<{
  userId: string | null;
  error: NextResponse | null;
}> {
  const { userId, error } = await requireSession();
  if (error) return { userId: null, error };

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: EFFECTIVE_PLAN_SELECT,
  });
  if (!user) {
    return {
      userId: null,
      error: NextResponse.json({ error: "User not found" }, { status: 404 }),
    };
  }
  if (await hasInspirationAccess(userId!, effectivePlan(user as EffectivePlanUser))) {
    return { userId, error: null };
  }

  if (await userHoldsEditorSeat(userId!)) return { userId, error: null };

  return {
    userId: null,
    error: NextResponse.json(
      { error: "This is a Pro feature. Upgrade to access it." },
      { status: 403 },
    ),
  };
}
