/**
 * View-state persistence for the Notion-style post planner.
 *
 * Active (default) hides POSTED-phase posts; All shows every phase.
 *
 * Switched to filtering by `creativePhase` (post planner v2). The
 * legacy PostStatus-based filter is gone; FAILED / CANCELLED / REJECTED
 * posts now stay visible in Active as long as their phase isn't POSTED,
 * which matches creator intuition.
 */

import {
  PHASE_ORDER,
  coerceCreativePhase,
  type CreativePhase,
} from "./creative-phase";
import { PlannerPost } from "./grouping";

export type PlannerView = "active" | "all";

export const DEFAULT_VIEW: PlannerView = "active";

/**
 * Phases hidden in the "active" view. Currently just POSTED.
 * Keep in sync with prisma/schema.prisma `CreativePhase` enum.
 */
export const TERMINAL_PHASES: ReadonlySet<CreativePhase> = new Set<CreativePhase>([
  "POSTED",
]);

const STORAGE_KEY = "planner-view-v1";

export function coerceView(raw: unknown): PlannerView {
  if (raw === "active" || raw === "all") return raw;
  return DEFAULT_VIEW;
}

export function readView(): PlannerView {
  if (typeof window === "undefined") return DEFAULT_VIEW;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw == null) return DEFAULT_VIEW;
    return coerceView(raw);
  } catch {
    return DEFAULT_VIEW;
  }
}

export function writeView(view: PlannerView): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, view);
  } catch {
    /* localStorage unavailable */
  }
}

export function postVisibleInView(phase: CreativePhase, view: PlannerView): boolean {
  if (view === "all") return true;
  return !TERMINAL_PHASES.has(phase);
}

export function visiblePostsForView(
  posts: ReadonlyArray<PlannerPost>,
  view: PlannerView,
): PlannerPost[] {
  if (view === "all") return [...posts];
  return posts.filter((p) =>
    postVisibleInView(coerceCreativePhase(p.creativePhase), view),
  );
}

export function phasesForView(view: PlannerView): CreativePhase[] {
  if (view === "all") return [...PHASE_ORDER];
  return PHASE_ORDER.filter((p) => !TERMINAL_PHASES.has(p));
}
