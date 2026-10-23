"use client";

import { RoadmapRolloutNotice } from "./RoadmapRolloutNotice";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { sessionIsEditor } from "@/lib/editor/session";
import { useAdminImpersonationStatus } from "@/lib/admin/use-admin-impersonation";
import { useImpersonationStatus } from "@/lib/community/use-impersonation";
import { useReducedMotion } from "framer-motion";
import { Map as MapIcon, PartyPopper } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Confetti } from "@/components/ui/Confetti";
import { PageHeader } from "@/components/ui/PageHeader";
import { CreatorOnboardingRoadmapCard } from "@/components/creator/CreatorOnboardingRoadmapCard";
import { WelcomeVideoPlayer } from "@/components/creator/WelcomeVideoPlayer";
import {
  creatorRoadmapPutAway,
  type CreatorOnboardingRoadmap,
} from "@/lib/creator/onboarding-roadmap-shared";
import { notifyOnboardingDisplayChanged } from "@/lib/onboarding/display-sync";

/**
 * Persist one of the two DISPLAY stamps. Best effort on purpose: this is
 * chrome, and a failed write costs a repeated burst or a dismissal that has to
 * be pressed again, never a wrong answer about what the creator has set up.
 *
 * Rides `PATCH /api/user/profile` because that route is already the one place a
 * per-user display stamp is persisted (`joinDiscordDismissed`,
 * `v1NoticeDismissed`, the two app-shell banners) — and because it is
 * SERVER-SIDE, which is the whole point of the 2026-09-06 ruling: the owner
 * opens this on more than one device, and localStorage is per-browser.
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
 * confetti or something when you go back to it"*.
 *
 * ═══ DISMISS IS BACK, AND THE VIDEOS MOVED (2026-09-06) ═════════════════════
 * Owner, shown a 100%-complete page: *"You should be able to dismiss it. This
 * page should not stay there. Videos will always be in settings."*
 *
 * That RETRACTS two sentences this page used to print — "This page stays here
 * once you're done" and "This page stays here, so you can come back and
 * re-watch any video whenever you want" — and it supersedes the 2026-09-04
 * ruling (*"everyone should get the onboarding roadmap page"*) only for the
 * creators who ASK to be finished with it. Everyone still gets the page; a
 * finished creator can now put it away.
 *
 * ⛳ WHAT "PUT AWAY" MOVES, AND WHAT IT DELIBERATELY DOES NOT:
 *  1. THE NAV ROW goes — `creatorRoadmapHidden` in the Sidebar. That predicate
 *     ANDs the stamp with a FINISHED roadmap, so a creator who dismisses and
 *     then disconnects every account gets their row back automatically.
 *  2. ⛔ NOT THE PAGE ITSELF. There is no `if (dismissed) return null` and no
 *     redirect in `app/roadmap/page.tsx`, and both absences are load-bearing:
 *     the pair of them served a real MANUAL/MAX account 106 characters of empty
 *     `<main>` on 2026-09-05, and the redirect half was one leg of the
 *     2026-08-31 ping-pong with `creatorOnboardingBounce`. The URL keeps
 *     working, which is what makes the videos reachable from Settings forever
 *     without un-dismissing anything.
 *  3. AND NOT THE DASHBOARD CARD, which never read the stamp — it self-hides at
 *     `done >= total` from the live predicates (`CreatorOnboardingRoadmapCard`).
 *
 * ⚠️ ONLY OFFERED AT 100%. `complete` is the live count, never the stamp this
 * button writes. Dismissal must not be reachable while `creatorOnboardingBounce`
 * would still send the creator here — that is the one combination that could
 * make the nav row disappear from under somebody who is being bounced to it,
 * and `creatorRoadmapHidden`'s second half is the guard that holds even if this
 * button is somehow pressed anyway (a stale tab, a hand-rolled PATCH).
 *
 * ⛔ AND WHAT THIS PAGE STILL DOES NOT TOUCH. `roadmap.display` is attached
 * AFTER `buildCreatorOnboardingRoadmap` runs (see `getCreatorOnboardingRoadmap`),
 * so nothing here can move `pct`, `done`, `total`, `trail` or `nextStep`, and
 * nothing here can unlock a nav-gated route.
 */
export function CreatorRoadmapPageBody({
  roadmap,
  bounceNotice,
  suppressRolloutNotice = false,
}: {
  roadmap: CreatorOnboardingRoadmap;
  /**
   * One sentence naming the page a creator was just bounced off, resolved
   * server-side by `creatorBounceNotice(?from=)`. Undefined on a normal visit.
   *
   * ⛳ THE BOUNCE WAS SILENT AND THAT WAS THE BUG (2026-09-06). It is a
   * redirect, not a lockout — /roadmap always works — but a creator who
   * clicked "Auto Poster" or "Get more credits" was returned here with no
   * message at all, and those two sidebar rows carry no "Locked:" caption
   * either (`/posts/create` is ungateable, so it can never have one). This is
   * the explanation that was missing.
   */
  bounceNotice?: string | null;
  suppressRolloutNotice?: boolean;
}) {
  const complete = roadmap.done >= roadmap.total;
  const reduceMotion = useReducedMotion();
  const router = useRouter();
  const { data: session } = useSession();
  const adminActAs = useAdminImpersonationStatus();
  const viewAs = useImpersonationStatus();
  const editorSession = sessionIsEditor(session?.user as { role?: string; teamMemberships?: { role?: string }[] } | undefined);
  const editorSelf = editorSession && adminActAs.status !== "impersonating" && !viewAs.impersonating;

  // Seeded from the SERVER stamp, so the burst survives neither a refresh nor a
  // second device. Absent `display` (a fixture, a client rebuild) reads as
  // "already celebrated": a missing stamp must not manufacture a burst.
  const [celebrating, setCelebrating] = useState(false);
  const [dismissed, setDismissed] = useState(creatorRoadmapPutAway(roadmap));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (editorSelf && adminActAs.status === "not-impersonating" && !viewAs.loading) router.replace("/editor");
  }, [editorSelf, adminActAs.status, viewAs.loading, router]);

  useEffect(() => {
    if (editorSelf) return;
    if (!complete) return;
    if (roadmap.display === undefined || roadmap.display.celebrated) return;
    // Stamped even under reduced motion. The celebration is the MOMENT, not the
    // animation: a creator who asked for less motion still gets the line, and
    // must not have a burst waiting for them the day they change that setting.
    if (!reduceMotion) setCelebrating(true);
    void patchRoadmapDisplay({ roadmapCelebrated: true });
  }, [editorSelf, complete, roadmap.display, reduceMotion]);

  /**
   * Put it away, then LEAVE — exactly as the editor's `putAway` does. The page
   * still renders for a dismissed creator (see the docblock), so without the
   * navigation the press would look like it did nothing at all.
   */
  const putAway = useCallback(async () => {
    setBusy(true);
    const ok = await patchRoadmapDisplay({ roadmapDismissed: true });
    if (ok) {
      setDismissed(true);
      // ONLY on an accepted write: the Sidebar re-FETCHES its own roadmap
      // rather than hiding the row locally, so a failed PATCH leaves the row
      // exactly where it was. See lib/onboarding/display-sync.ts.
      notifyOnboardingDisplayChanged();
      router.replace("/dashboard");
      return;
    }
    setBusy(false);
  }, [router]);

  if (editorSelf) return adminActAs.status === "error" ? <p className="p-6 text-themed-muted">We could not verify your workspace. Please refresh this page.</p> : null;

  return (
    <div className="mx-auto max-w-2xl px-6 py-8">
      <Confetti active={celebrating} onComplete={() => setCelebrating(false)} />
      <PageHeader
        className="mb-6"
        icon={MapIcon}
        title="Onboarding"
        description="Your setup checklist for Ripple."
      />

      {!suppressRolloutNotice && roadmap.display?.rolloutPending && roadmap.display.rolloutVersion && (
        <RoadmapRolloutNotice version={roadmap.display.rolloutVersion} />
      )}

      {/* Why you are here, when you did not choose to be. Sits above the
          checklist because it is the answer to the question the creator just
          asked by clicking. Informational, not an error: nothing went wrong,
          the page is simply not open yet. */}
      {bounceNotice ? (
        <p
          role="status"
          className="mb-6 rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground"
        >
          {bounceNotice}
        </p>
      ) : null}

      {/* ── THE WELCOME VIDEO, ABOVE THE ROADMAP ─────────────────────────────
          Owner, 2026-09-16: *"put it above the roadmap"*. The same lesson the
          first-visit popup plays, so a creator who closed the popup has one
          obvious place to find it again — and the reason the completion copy
          below no longer promises the videos live in Settings. Nothing renders
          when no admin has chosen one. */}
      {roadmap.welcomeVideo && (
        <section data-testid="roadmap-welcome-video" className="mb-4 rounded-2xl surface-card p-5">
          <h2 className="text-heading-3 text-themed">Welcome to Ripple</h2>
          <p className="mt-1 mb-3 text-sm text-themed-muted">
            A walkthrough of the whole product. Re-watch it any time.
          </p>
          <WelcomeVideoPlayer video={roadmap.welcomeVideo} />
        </section>
      )}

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
          {/* ⛳ THE FIRST HALF FLIPS ONCE IT IS DONE, read off a capture: a
              creator who arrives here from that Settings row has ALREADY put
              the page away, and telling them to do it beside a button that is
              no longer rendered is an instruction with no control.

              ⚠️ THE "your videos stay in Settings" PROMISE IS GONE with the
              step videos (owner, 2026-09-16). Settings still opens this page,
              and the welcome video is at the top of it, so the sentence would
              now point past the very thing it was promising. */}
          <p className="mt-2 text-sm text-themed-muted">
            {dismissed
              ? "Every step is done. You put this page away."
              : "Every step is done. Put this page away when you are finished with it."}
          </p>
          {!dismissed && (
            <Button
              variant="secondary"
              size="sm"
              className="mt-4"
              data-testid="roadmap-dismiss"
              isLoading={busy}
              onClick={() => void putAway()}
            >
              Put onboarding away
            </Button>
          )}
        </div>
      )}

      <CreatorOnboardingRoadmapCard alwaysShow initialRoadmap={roadmap} />
    </div>
  );
}
