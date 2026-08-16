import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { CreatorRoadmapPageBody } from "@/components/creator/CreatorRoadmapPageBody";
import { authOptions } from "@/lib/auth";
import { resolveActingUserId } from "@/lib/community/acting-user";
import { getCreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap";

export const metadata: Metadata = {
  title: "Your roadmap",
  description: "Everything to set up on Ripple, in order.",
};

/**
 * /roadmap — THE CREATOR ROADMAP'S PERMANENT HOME.
 *
 * ═══ THE BUG THIS EXISTS TO FIX ═════════════════════════════════════════════
 *
 * Owner, verbatim: *"The roadmap on the admin dashboard for the user, like the
 * creator — I still don't see that yet."*
 *
 * He was right, and there were two reasons at once:
 *
 *   1. THE ROADMAP WAS NOT A PAGE. It only ever existed as
 *      `CreatorOnboardingRoadmapCard` embedded inline on /dashboard and
 *      /posts/create by `CreatorWorkspaceHub`. There was no route to visit and
 *      no nav entry for a plain creator (the sidebar's two "Roadmap" items are
 *      the BRAND and COMMUNITY leader builders, a different feature entirely).
 *   2. THE CARD SELF-DESTRUCTS ON SUCCESS. `if (complete && !alwaysShow) return
 *      null` — finish the six steps and it renders nothing, permanently,
 *      everywhere. The owner's own account is fully onboarded, which is exactly
 *      why he saw nothing anywhere he looked.
 *
 * So the checklist was reachable only from surfaces that stop showing it the
 * moment it succeeds. This page is the fix for BOTH: a fixed address that
 * always renders, complete or not, with an explicit "you're all set" state
 * instead of an empty space.
 *
 * ═══ WHAT THIS PAGE IS NOT ══════════════════════════════════════════════════
 *
 * It is NOT a second roadmap and NOT a copy of the card's markup. It renders
 * the same `CreatorOnboardingRoadmapCard`, so the inline nudge and the page can
 * never drift into two different checklists. The inline card is untouched and
 * still appears on /dashboard and /posts/create while onboarding is
 * outstanding — the bug was the disappearance, not the card.
 *
 * It is also NOT the org-scoped `Roadmap`/`RoadmapStep` model behind
 * /community/roadmap and /editor/roadmap. Creator steps are PREDICATES OVER
 * LIVE STATE ("has a live ConnectedAccount", "is in the Discord guild"), which
 * is why they auto-complete and why nobody can type one into a form. See
 * lib/creator/onboarding-roadmap-overrides.ts for that boundary.
 *
 * ═══ WHY IT READS THE ROADMAP SERVER-SIDE ═══════════════════════════════════
 *
 * The card normally fetches `/api/creator/onboarding-roadmap` on mount and
 * renders `null` until it resolves — and `null` again if that fetch FAILS. On
 * an inline card that is correct (a slow fetch must not push the page around).
 * On the one page whose entire job is "your roadmap is always here", a blank
 * body on a failed fetch would be a fresh instance of the very complaint. So
 * the roadmap is resolved here, in the same call the API route itself makes,
 * and handed to the card as `initialRoadmap` — first paint, no loading frame,
 * no second round trip.
 *
 * ═══ ACCESS ════════════════════════════════════════════════════════════════
 *
 * "/roadmap" is registered in `CREATOR_ROUTE_PREFIXES` (middleware.ts), so an
 * anonymous hit is already redirected to /login and a flagless role=BRAND owner
 * to /brand/dashboard before this ever runs. The session check below is
 * defence in depth. `resolveActingUserId` is used rather than the raw session
 * id so a leader's read-only "View as" and an admin's "Log in as" show the
 * roadmap of the creator being viewed, matching every other creator surface.
 *
 * ⚠️ THIS ROUTE IS DELIBERATELY UNGATEABLE — see `CREATOR_UNGATEABLE_PATHS`.
 * Locking the roadmap behind a roadmap step is a creator who is told to finish
 * a checklist they cannot open.
 */
export default async function CreatorRoadmapPage() {
  const session = await getServerSession(authOptions);
  const sessionUserId = (session?.user as { id?: string } | undefined)?.id;
  if (!sessionUserId) redirect("/login");

  const acting = await resolveActingUserId(sessionUserId);
  if (("error" in acting && acting.error) || !acting.actingUserId) redirect("/login");

  const roadmap = await getCreatorOnboardingRoadmap(acting.actingUserId);

  // The body lives in its own component so the visual harness renders the REAL
  // page rather than a copy of it — see CreatorRoadmapPageBody.
  return <CreatorRoadmapPageBody roadmap={roadmap} />;
}
