/**
 * Planner grouping mode — the "Group" half of the Group & sort control.
 *
 * Deliberately a SIBLING of lib/planner/post-sort.ts rather than an extension
 * of it: the two axes are independent (you can sort a flat list, and you can
 * sort inside groups), and post-sort.ts's storage key + parsing are already
 * covered by their own tests. Same localStorage-with-SSR-safe-default pattern,
 * different key.
 *
 * Only two modes, because the PRD's §4 table is explicit: *"Grouping — None by
 * default — flat, soonest first, under light section headers"*, and D7 kills
 * "the status→campaign double nesting". `phase` keeps the previous two-level
 * behaviour reachable for creators who liked it, and it is the mode the whole
 * existing `groupPosts`/`buildSections` path still serves untouched.
 */
export type PlannerGroupMode = "none" | "phase";

export const PLANNER_GROUP_MODES: readonly PlannerGroupMode[] = [
  "none",
  "phase",
];

export const PLANNER_GROUP_LABELS: Record<PlannerGroupMode, string> = {
  none: "No grouping",
  phase: "Group by phase",
};

/**
 * Flat is the default for EVERY user, new or returning. "Flat is the least
 * intimidating; grouping is a power feature" (§6b Q7).
 */
export const DEFAULT_PLANNER_GROUP_MODE: PlannerGroupMode = "none";

const STORAGE_KEY = "planner:groupMode";

export function isPlannerGroupMode(v: unknown): v is PlannerGroupMode {
  return v === "none" || v === "phase";
}

/** Read the persisted grouping mode (safe default "none"); SSR-safe. */
export function readPlannerGroupMode(): PlannerGroupMode {
  if (typeof window === "undefined") return DEFAULT_PLANNER_GROUP_MODE;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return isPlannerGroupMode(raw) ? raw : DEFAULT_PLANNER_GROUP_MODE;
  } catch {
    return DEFAULT_PLANNER_GROUP_MODE;
  }
}

/** Persist the chosen grouping mode; best-effort (ignores storage errors). */
export function writePlannerGroupMode(mode: PlannerGroupMode): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    /* private mode / quota — non-fatal */
  }
}
