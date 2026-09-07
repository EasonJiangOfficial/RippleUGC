/**
 * Stamp the first visit to the inspiration library.
 *
 * Owner, 2026-08-27: *"use inspiration library should be a step just checking
 * out the inspriatoin library"*. The onboarding step waits on this column, and
 * OPENING the page is the whole predicate — not saving, searching, or asking
 * the research agent.
 *
 * ⛳ FIRST-WINS. The `inspirationVisitedAt: null` guard means the second and
 * every later visit match zero rows, so the date keeps saying WHEN they first
 * looked instead of being overwritten to "just now" forever. It also keeps the
 * cost at one indexed no-op update rather than a real write per page load.
 *
 * ⚠️ NEVER THROWS. This is a side effect of RENDERING A PAGE, so a database
 * hiccup must not turn the inspiration library into an error screen — the
 * worst case is that the step ticks on the next visit instead. `updateMany`
 * rather than `update` for the same reason: a missing row is a no-op, not a
 * P2025.
 */
import { prisma } from "@/lib/prisma";

export async function markInspirationVisited(userId: string): Promise<void> {
  try {
    await prisma.user.updateMany({
      where: { id: userId, inspirationVisitedAt: null },
      data: { inspirationVisitedAt: new Date() },
    });
  } catch (err) {
    console.error("[inspiration-visit] could not stamp first visit", err);
  }
}
