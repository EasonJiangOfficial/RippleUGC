/**
 * Creative-production workflow phase — the planner's primary grouping axis.
 *
 * Mirrors the Prisma `CreativePhase` enum in prisma/schema.prisma. Keep
 * this list in sync if the enum changes.
 *
 * Independent of `PostStatus` (which drives the worker publishing pipeline).
 * Users freely move posts between phases via the planner dropdown — there
 * is NO transition matrix; any phase can move to any other phase. The
 * worker writes `POSTED` on full publish and `ERROR` on partial publish;
 * everything else is user-driven.
 */

// ─── Enum mirror ────────────────────────────────────────────────────────────

export const CREATIVE_PHASES = [
  "NOT_STARTED",
  "FILMING",
  "EDITING",
  "FEEDBACK",
  "ERROR",
  "POSTED",
] as const;

export type CreativePhase = (typeof CREATIVE_PHASES)[number];

/**
 * Display order for top-level phase groups. Reads left-to-right as the
 * content-creation workflow: ideation -> filming -> editing -> review ->
 * live.
 */
export const PHASE_ORDER: ReadonlyArray<CreativePhase> = [
  "NOT_STARTED",
  "FILMING",
  "EDITING",
  "FEEDBACK",
  "ERROR",
  "POSTED",
];

/**
 * Phases that should default to EXPANDED in the planner. The terminal
 * POSTED phase is collapsed by default (work that's already shipped — no
 * action needed). Everything earlier in the workflow is expanded so a
 * fresh user sees what they need to act on.
 */
export const ACTIVE_PHASES: ReadonlySet<CreativePhase> = new Set<CreativePhase>([
  "NOT_STARTED",
  "FILMING",
  "EDITING",
  "FEEDBACK",
  "ERROR",
]);

/**
 * The complement of {@link ACTIVE_PHASES}: phases whose work is DONE and which
 * therefore lose the row-budget fight in `GET /api/posts` (see that route's
 * two-leg query). DERIVED, never hand-listed, so the two lists cannot drift
 * apart into a gap that silently swallows rows.
 *
 * The route splits on `{ notIn: TERMINAL_PHASES }` / `{ in: TERMINAL_PHASES }`,
 * which partitions EVERY value: a new phase added to `CREATIVE_PHASES` and
 * forgotten in `ACTIVE_PHASES` shows up in the terminal (sacrificial) leg
 * rather than falling out of both, and a legacy value that is in neither list
 * lands in the active leg — the fail-safe direction, matching
 * `coerceCreativePhase`'s "never silently drop posts" rule.
 */
export const TERMINAL_PHASES: ReadonlyArray<CreativePhase> =
  CREATIVE_PHASES.filter((phase) => !ACTIVE_PHASES.has(phase));

// ─── Pill styling ───────────────────────────────────────────────────────────

export interface PhasePillStyle {
  readonly label: string;
  /** Pill background + text classes (no border). */
  readonly className: string;
}

/**
 * Visual styling for each phase pill. Tints are tuned to read left-to-right
 * as a workflow gradient (neutral -> blue -> purple -> amber -> green).
 */
export const PHASE_PILL_STYLES: Readonly<Record<CreativePhase, PhasePillStyle>> = {
  NOT_STARTED: {
    label: "Not started",
    className: "bg-black/5 text-themed-muted dark:bg-white/10 dark:text-themed-muted",
  },
  FILMING: {
    label: "Filming",
    className: "bg-blue-500/15 text-blue-700 dark:text-blue-300",
  },
  EDITING: {
    label: "Editing",
    className: "bg-purple-500/15 text-purple-700 dark:text-purple-300",
  },
  FEEDBACK: {
    label: "Feedback",
    className: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  },
  ERROR: {
    label: "Publish error",
    className: "bg-red-500/15 text-red-700 dark:text-red-300",
  },
  POSTED: {
    label: "Posted",
    className: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  },
};

// ─── Coercion ───────────────────────────────────────────────────────────────

/**
 * Coerce a raw value into a known `CreativePhase`. Unknown values fall
 * back to `NOT_STARTED` so we never silently drop posts — a missing /
 * legacy value renders in the obvious "needs attention" bucket rather
 * than vanishing.
 */
export function coerceCreativePhase(raw: unknown): CreativePhase {
  if (typeof raw !== "string") return "NOT_STARTED";
  if ((CREATIVE_PHASES as ReadonlyArray<string>).includes(raw)) {
    return raw as CreativePhase;
  }
  return "NOT_STARTED";
}
