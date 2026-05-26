/**
 * Planner phase visibility.
 *
 * The legacy Active/All view toggle was removed (2026-05-26) — users
 * were confused when they manually moved a row to POSTED and the
 * Active view silently hid it. With the creative-phase model, all
 * 5 phases are first-class, so we always render every phase.
 *
 * The helpers below are kept as thin pass-throughs so call sites that
 * still pipe a `view` argument don't break; they all just return the
 * full set now.
 */

import { PHASE_ORDER, type CreativePhase } from "./creative-phase";
import { PlannerPost } from "./grouping";

/**
 * Returns all five planner phases in canonical order.
 */
export function phasesForView(): CreativePhase[] {
  return [...PHASE_ORDER];
}

/**
 * Returns the input post list unchanged — every phase is visible.
 */
export function visiblePostsForView(
  posts: ReadonlyArray<PlannerPost>,
): PlannerPost[] {
  return [...posts];
}
