/**
 * Stamp the first visit to the creator's editing page.
 *
 * Owner, 2026-09-04: *"I need to add, chekc out editing page to it for pro and
 * max plan"*. The onboarding step waits on this column, and OPENING the page is
 * the whole predicate — not sending a clip, not accepting a cut.
 *
 * ⛳ THE TWIN OF `markInspirationVisited`, ON PURPOSE. Same step shape ("just go
 * and look"), same first-wins nullable timestamp, same never-throws contract. A
 * second, cleverer mechanism for the same fact would only give the two steps a
 * way to disagree about what "visited" means.
 *
 * ⛳ FIRST-WINS. The `editingVisitedAt: null` guard means the second and every
 * later visit match zero rows, so the date keeps saying WHEN they first looked
 * instead of being overwritten to "just now" forever. It also keeps the cost at
 * one indexed no-op update rather than a real write per page load.
 *
 * ⚠️ NEVER THROWS. This is a side effect of RENDERING A PAGE, so a database
 * hiccup must not turn the editing queue into an error screen — the worst case
 * is that the step ticks on the next visit instead. `updateMany` rather than
 * `update` for the same reason: a missing row is a no-op, not a P2025.
 */
import { prisma } from "@/lib/prisma";

export async function markEditingVisited(userId: string): Promise<void> {
  try {
    await prisma.user.updateMany({
      where: { id: userId, editingVisitedAt: null },
      data: { editingVisitedAt: new Date() },
    });
  } catch (err) {
    console.error("[editing-visit] could not stamp first visit", err);
  }
}
