"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useReducedMotion } from "framer-motion";
import { GraduationCap, Map as MapIcon, PartyPopper } from "lucide-react";
import { Confetti } from "@/components/ui/Confetti";
import { PageHeader } from "@/components/ui/PageHeader";
import { CreatorOnboardingRoadmapCard } from "@/components/creator/CreatorOnboardingRoadmapCard";
import {
  CREATOR_ROADMAP_COURSE_PATH,
  type CreatorOnboardingRoadmap,
} from "@/lib/creator/onboarding-roadmap-shared";

/**
 * Stamp the completion burst as played. Best effort on purpose: this is chrome,
 * and a failed write costs a repeated burst, never a wrong answer about what
 * the creator has actually set up.
 *
 * Rides `PATCH /api/user/profile` because that route is already the one place a
 * per-user display stamp is persisted (`joinDiscordDismissed`,
 * `v1NoticeDismissed`, the two app-shell banners).
 */
async function patchRoadmapCelebrated(): Promise<void> {
  try {
    await fetch("/api/user/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ roadmapCelebrated: true }),
    });
  } catch {
    // Nothing to do. A missed stamp replays one burst.
  }
}

/**
 * The creator onboarding page's body.
 *
 * Owner, 2026-08-26: *"When onboarding finishes, the page should Throw up
 * confetti or something when you go back to it"*.
 *
 * ═══ THE PAGE IS ALWAYS THE ROADMAP NOW (2026-09-05) ════════════════════════
 * Owner's V2 ruling, 2026-09-04: *"everyone should get the onboarding roadmap
 * page, people who are already onboarded too"*, said again the next day when he
 * was shown the Max account's sidebar: *"wheres onboarding in the nav bar"*.
 *
 * ⛔ SO THERE IS NO `if (dismissed) return null` HERE ANY MORE, AND THAT LINE
 * IS WHY THIS BLOCK IS LONG. It stood here while `app/roadmap/page.tsx`
 * redirected a put-away creator to /dashboard, and the redirect was its whole
 * stated precondition — the branch only ever fired for the one tick between the
 * press and the router moving. The redirect was deleted the same day the
 * Sidebar stopped filtering its own row, and this early return was not, so
 * /roadmap served a put-away creator an EMPTY content area: 106 characters of
 * `<main>`, no text, the nav still highlighting "Onboarding". Reproduced in a
 * browser on a real MANUAL/MAX account at 100%, which is by construction the
 * only creator the "Put onboarding away" button was ever offered to. The nav
 * row the owner asked for pointed at nothing at all.
 *
 * ⛳ AND THE BUTTON WENT WITH IT, WHICH IS A DECISION AND NOT A TIDY-UP.
 * `User.roadmapDismissedAt` drove exactly three things: this early return, the
 * Sidebar row and the /roadmap redirect. The last two were deleted by the
 * 2026-09-04 ruling; the dashboard card never read the stamp at all (it
 * self-hides at `done >= total` from the live predicates —
 * `CreatorOnboardingRoadmapCard`). So after that ruling the stamp changed
 * nothing a creator could see, and a button whose only effect was the blank
 * page above is the defect, not the feature. The stamp, the column and
 * Settings -> Setup Guide -> "Bring back" are untouched: a creator who already
 * pressed it now simply gets their roadmap back, which is what the ruling says
 * they should have.
 *
 * ⛳ AND THE COURSE IS REACHABLE FROM HERE, not only from a lesson poster inside
 * an open row. `creatorRoadmapCourseHref` had exactly one call site
 * (`CreatorOnboardingRoadmapCard`), so a creator with every step done — no open
 * row, no posters — had no route at all to the page ruling 4 exists to ship.
 *
 * ⛔ AND WHAT THIS PAGE STILL DOES NOT TOUCH. `roadmap.display` is attached
 * AFTER `buildCreatorOnboardingRoadmap` runs (see `getCreatorOnboardingRoadmap`),
 * so nothing here can move `pct`, `done`, `total`, `trail` or `nextStep`, and
 * nothing here can unlock a nav-gated route.
 */
export function CreatorRoadmapPageBody({
  roadmap,
}: {
  roadmap: CreatorOnboardingRoadmap;
}) {
  const complete = roadmap.done >= roadmap.total;
  const reduceMotion = useReducedMotion();

  // Seeded from the SERVER stamp, so the burst survives neither a refresh nor a
  // second device. Absent `display` (a fixture, a client rebuild) reads as
  // "already celebrated": a missing stamp must not manufacture a burst.
  const [celebrating, setCelebrating] = useState(false);

  useEffect(() => {
    if (!complete) return;
    if (roadmap.display === undefined || roadmap.display.celebrated) return;
    // Stamped even under reduced motion. The celebration is the MOMENT, not the
    // animation: a creator who asked for less motion still gets the line, and
    // must not have a burst waiting for them the day they change that setting.
    if (!reduceMotion) setCelebrating(true);
    void patchRoadmapCelebrated();
  }, [complete, roadmap.display, reduceMotion]);

  return (
    <div className="mx-auto max-w-2xl px-6 py-8">
      <Confetti active={celebrating} onComplete={() => setCelebrating(false)} />
      <PageHeader
        className="mb-6"
        icon={MapIcon}
        title="Onboarding"
        description="Everything to set up on Ripple, in order. This page stays here once you're done."
      />

      {/* ⛳ THE SECOND DOOR TO THE COURSE, and the only one a finished creator
          has. The lesson posters live inside an OPEN step row, so a roadmap at
          100% has none of them. Mirrors the "Back to onboarding" link the
          course page carries, so the two pages point at each other. */}
      <p className="mb-8">
        <Link
          href={CREATOR_ROADMAP_COURSE_PATH}
          data-testid="roadmap-course-link"
          className="inline-flex items-center gap-1.5 text-control text-[var(--color-primary)] hover:opacity-80"
        >
          <GraduationCap className="h-3.5 w-3.5" aria-hidden="true" />
          How to use Ripple
        </Link>
      </p>

      {/* The celebration is a card, not a poster: 48px display type is barred
          from in-app surfaces by __tests__/design/no-display-type-on-app-surfaces,
          and a finished checklist does not need shouting at. */}
      {complete && (
        <div
          data-testid="roadmap-celebration"
          className="mb-4 rounded-2xl surface-card p-5"
        >
          <div className="flex items-center gap-2">
            <PartyPopper className="h-4 w-4 shrink-0 text-[var(--color-success)]" />
            <h2 className="text-heading-3 text-themed">You are set up</h2>
          </div>
          <p className="mt-2 text-sm text-themed-muted">
            Every step is done. This page stays here, so you can come back and
            re-watch any video whenever you want.
          </p>
        </div>
      )}

      <CreatorOnboardingRoadmapCard alwaysShow initialRoadmap={roadmap} />
    </div>
  );
}
