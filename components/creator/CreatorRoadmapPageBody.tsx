"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useReducedMotion } from "framer-motion";
import { Map as MapIcon, PartyPopper } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Confetti } from "@/components/ui/Confetti";
import { PageHeader } from "@/components/ui/PageHeader";
import { CreatorOnboardingRoadmapCard } from "@/components/creator/CreatorOnboardingRoadmapCard";
import type { CreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap-shared";
import { notifyOnboardingDisplayChanged } from "@/lib/onboarding/display-sync";

/**
 * Persist one of the two DISPLAY stamps. Best effort on purpose: this is
 * chrome, and a failed write costs a repeated burst or a dismissal that did not
 * stick, never a wrong answer about what the creator has actually set up.
 *
 * Rides `PATCH /api/user/profile` because that route is already the one place
 * a per-user dismissal is persisted (`joinDiscordDismissed`,
 * `v1NoticeDismissed`, the two app-shell banners). One column per dismissible
 * surface, one session-scoped writer, no second way to dismiss a thing.
 */
async function patchRoadmapDisplay(
  body: { roadmapCelebrated: true } | { roadmapDismissed: boolean },
): Promise<boolean> {
  try {
    const res = await fetch("/api/user/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * The creator onboarding page's body.
 *
 * Owner, 2026-08-26: *"When onboarding finishes, the page should Throw up
 * confetti or something when you go back to it and then there should be a
 * button to basically dismiss onboarding or something That gets rid of the
 * page"*.
 *
 * ═══ WHAT "GETS RID OF THE PAGE" COVERS, EXACTLY ════════════════════════════
 *  1. THIS PAGE stops being a checklist and becomes a one-line "put away" note
 *     with a way back. The URL keeps working, which is the whole reversibility
 *     story: a page that reports live setup state must never be a one-way door.
 *     ⛳ SINCE 2026-09-05 THIS IS THE ONLY THING THE STAMP DOES. Measured, not
 *     assumed: grep `creatorRoadmapPutAway` and the only consumer left that
 *     changes what a creator can reach is this component's own body state.
 *  2. ⛔ NOT THE SIDEBAR ENTRY, ANY MORE. It filtered the Onboarding row on
 *     `creatorRoadmapPutAway(roadmap)` until 2026-09-05, when the owner asked
 *     *"wheres onboarding in the nav bar"* against his own V2 ruling
 *     (*"everyone should get the onboarding roadmap page, people who are
 *     already onboarded too"*). The row is always there now, and so is the
 *     page — see the ⛔ notes in components/layout/Sidebar.tsx and
 *     app/roadmap/page.tsx.
 *  3. AND NOT THE DASHBOARD CARD EITHER, which never read this stamp. Every
 *     other onboarding nudge renders `CreatorOnboardingRoadmapCard` WITHOUT
 *     `alwaysShow`, and that card self-hides at `done >= total` from the live
 *     predicates alone. Dismissal is only offered once the roadmap is complete,
 *     so by the time this stamp can exist those surfaces have already gone.
 *
 * ⛔ AND WHAT IT DOES NOT TOUCH. `roadmap.display` is attached AFTER
 * `buildCreatorOnboardingRoadmap` runs (see `getCreatorOnboardingRoadmap`), so
 * dismissal cannot move `pct`, `done`, `total`, `trail` or `nextStep`, and
 * cannot unlock a nav-gated route. `creatorOnboardingBounce` reads `nextStep`
 * and nothing else — so a dismissed creator who then disconnects every account
 * is bounced back here and finds the real, unfinished checklist waiting, which
 * is the correct behaviour and not a bug.
 */
export function CreatorRoadmapPageBody({
  roadmap,
}: {
  roadmap: CreatorOnboardingRoadmap;
}) {
  const complete = roadmap.done >= roadmap.total;
  const reduceMotion = useReducedMotion();
  const router = useRouter();

  // ⛳ SEEDED FROM `dismissed AND complete`, not from `dismissed` alone.
  //
  // `app/roadmap/page.tsx` only redirects a put-away creator away when their
  // roadmap is FINISHED (see its docblock — redirecting on dismissal alone was
  // a blank-page ping-pong with the AppLayout bounce). So an UNFINISHED
  // dismissed creator now reaches this component on purpose, and seeding
  // `true` here would hand them the very blank page that fix removed.
  //
  // The optimistic branch below is unaffected: "Put onboarding away" only
  // renders when `complete`, so the same-tick dismissal it exists for is always
  // a complete roadmap.
  const [dismissed, setDismissed] = useState(
    roadmap.display?.dismissed === true && complete,
  );
  const [busy, setBusy] = useState(false);
  // Seeded from the SERVER stamp, so the burst survives neither a refresh nor a
  // second device. Absent `display` (a fixture, a client rebuild) reads as
  // "already celebrated": a missing stamp must not manufacture a burst.
  const [celebrating, setCelebrating] = useState(false);

  useEffect(() => {
    if (!complete || dismissed) return;
    if (roadmap.display === undefined || roadmap.display.celebrated) return;
    // Stamped even under reduced motion. The celebration is the MOMENT, not the
    // animation: a creator who asked for less motion still gets the line, and
    // must not have a burst waiting for them the day they change that setting.
    if (!reduceMotion) setCelebrating(true);
    void patchRoadmapDisplay({ roadmapCelebrated: true });
  }, [complete, dismissed, roadmap.display, reduceMotion]);

  const setDismissal = useCallback(async (next: boolean) => {
    setBusy(true);
    // Optimistic: the write is chrome, and leaving the button spinning behind a
    // round-trip is a worse failure than a dismissal that has to be repeated.
    setDismissed(next);
    const ok = await patchRoadmapDisplay({ roadmapDismissed: next });
    if (!ok) setDismissed(!next);
    // The Sidebar fetched its own roadmap and would keep the Onboarding row
    // until a hard reload. Announced ONLY on an accepted write, so a failed
    // dismissal leaves that row in place — matching the revert above.
    else {
      notifyOnboardingDisplayChanged();
      // AND LEAVE, exactly as the editor's `putAway` does. The early return
      // below renders nothing, and `app/roadmap/page.tsx` only redirects a
      // dismissed creator on a SERVER render — so without this the creator sat
      // on a blank page until they clicked something else.
      if (next) router.replace("/dashboard");
    }
    setBusy(false);
  }, [router]);

  // ⛔ NO "PUT AWAY" PAGE. Owner, 2026-08-28, shown exactly that: *"you
  // misunderstand me, after onboaridng is put away the onboarding page sho8uld
  // no longer show up"*. A placeholder that explains its own absence IS the
  // page still showing up.
  //
  // `app/roadmap/page.tsx` redirects a dismissed creator to /dashboard before
  // this component is reached, so this branch only fires in the same tick as
  // the optimistic dismissal above — the press, before the router moves. It
  // renders nothing rather than flashing a farewell card on the way out.
  //
  // Recovery is Settings -> Setup Guide -> the "Bring back" button. It cannot
  // live here any more: this page is the thing being removed.
  if (dismissed) return null;


  return (
    <div className="mx-auto max-w-2xl px-6 py-8">
      <Confetti active={celebrating} onComplete={() => setCelebrating(false)} />
      <PageHeader
        className="mb-8"
        icon={MapIcon}
        title="Onboarding"
        description="Everything to set up on Ripple, in order. This page stays here once you're done."
      />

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
          {/* ⚠️ NAME THE PLACE. This used to say "bring it back HERE", which is
              the one place it cannot be brought back: `app/roadmap/page.tsx`
              redirects a dismissed creator to /dashboard before this component
              renders, so the promise sent them to a page they can no longer
              open. The undo lives in Settings, exactly as the comment above the
              `dismissed` early-return says. */}
          <p className="mt-2 text-sm text-themed-muted">
            Every step is done. Put this page away when you are finished with it.
            To bring it back, go to Settings &rarr; Setup Guide and press
            &ldquo;Bring back&rdquo;.
          </p>
          <Button
            variant="secondary"
            size="sm"
            className="mt-4"
            data-testid="roadmap-dismiss"
            isLoading={busy}
            onClick={() => void setDismissal(true)}
          >
            Put onboarding away
          </Button>
        </div>
      )}

      <CreatorOnboardingRoadmapCard alwaysShow initialRoadmap={roadmap} />
    </div>
  );
}
