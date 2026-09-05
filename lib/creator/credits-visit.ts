/**
 * Stamp the first visit to the creator's credits page.
 *
 * Owner, 2026-09-05, handing over the step videos: *"these are the videos you
 * need to attach to the onboarding items, use the names of the files to figure
 * out what to attach, you might need to make more steps on onboarding for some
 * of these"*. `credits.mp4` had no step, so one was made for it, and OPENING
 * the page is the whole predicate — not buying a pack, not spending a credit.
 *
 * ⛳ THE STEP IT STAMPS WAS RENAMED AND MOVED LATER THE SAME DAY, to *"How
 * boosted versus normal UGC deals and credits work"*, sitting above the deal
 * step and carrying the boosted lesson as well. Nothing here changed: this is
 * still the credit half's predicate.
 *
 * ⛳ THE THIRD OF AN IDENTICAL FAMILY (`markInspirationVisited`,
 * `markEditingVisited`, this). Same step shape, same first-wins nullable
 * timestamp, same never-throws contract. A cleverer mechanism for the same
 * fact would only give the steps a way to disagree about what "visited" means.
 *
 * ⚠️ IT DOES NOT ASK WHAT PLAN THEY ARE ON. On an unmetered plan the step
 * completes without this stamp at all, and that rule lives in the roadmap
 * builder where it can follow an upgrade. Making the stamp plan-aware instead
 * would leave a creator who read this page on LITE and then bought PRO with a
 * step they cannot tick without opening the page a second time.
 *
 * ⛳ WAS "the step is SKIPPED for an unmetered plan" until 2026-09-05. The step
 * applies to every plan now; only the completion predicate is metered.
 *
 * ⚠️ NEVER THROWS, for the same reason as its twins: this is a side effect of
 * RENDERING A PAGE, so a database hiccup must not turn the credits page into an
 * error screen. `updateMany` rather than `update` so a missing row is a no-op,
 * not a P2025.
 */
import { prisma } from "@/lib/prisma";

export async function markCreditsVisited(userId: string): Promise<void> {
  try {
    await prisma.user.updateMany({
      where: { id: userId, creditsVisitedAt: null },
      data: { creditsVisitedAt: new Date() },
    });
  } catch (err) {
    console.error("[credits-visit] could not stamp first visit", err);
  }
}
