/**
 * Stamp the first visit to the creator's finances page.
 *
 * Owner, 2026-09-05, handing over the step videos: *"these are the videos you
 * need to attach to the onboarding items ... you might need to make more steps
 * on onboarding for some of these"*. `finances.mp4` had no step, so "Check your
 * finances" is one, and OPENING the page is the whole predicate — not being
 * paid, not exporting a report.
 *
 * ⛳ THE FOURTH OF AN IDENTICAL FAMILY (`markInspirationVisited`,
 * `markEditingVisited`, `markCreditsVisited`, this). Same first-wins nullable
 * timestamp, same never-throws contract, for the same reason.
 *
 * ⚠️ CALLED AFTER `redirectIfCreatorNavLocked`, NOT BEFORE. `/finances` is a
 * gateable route, a redirect throws, and stamping above the guard would credit
 * a creator who was bounced straight back off the page with having read it.
 * That is the ordering `/editing` states in its own page for its two guards.
 *
 * ⚠️ NEVER THROWS. A side effect of rendering a page must not be able to turn
 * that page into an error screen; the worst case here is that the step ticks on
 * the next visit instead. `updateMany` so a missing row is a no-op, not P2025.
 */
import { prisma } from "@/lib/prisma";

export async function markFinancesVisited(userId: string): Promise<void> {
  try {
    await prisma.user.updateMany({
      where: { id: userId, financesVisitedAt: null },
      data: { financesVisitedAt: new Date() },
    });
  } catch (err) {
    console.error("[finances-visit] could not stamp first visit", err);
  }
}
