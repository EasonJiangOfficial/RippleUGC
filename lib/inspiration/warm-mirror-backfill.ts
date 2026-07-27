/**
 * The pure planning half of `scripts/backfill-warm-video-mirrors.ts`.
 *
 * Split out of the script for one reason: the budget arithmetic is the part
 * that decides whether a backfill can break live scraping, and a rule that only
 * exists inside a `main()` cannot be tested. Everything here is pure — no DB, no
 * Redis, no clock — so the "stops at its daily budget" and "resumes without
 * redoing work" properties are asserted rather than hoped for.
 */
import { EXPECTED_CALLS_PER_TIKTOK_WARM } from "@/lib/inspiration/warm-mirror";

export interface RunBudget {
  /** Calls still available under the WARM ceiling today. */
  readonly headroom: number;
  /** What this run may actually spend (headroom, or less if --budget asked). */
  readonly budget: number;
  /** True when the warm ceiling is already reached — nothing to do today. */
  readonly exhausted: boolean;
}

/**
 * Resolve how many metered calls this run may cause.
 *
 * The clamp to `headroom` is the safety property, and it is deliberately
 * one-directional: `--budget` can only ever make a run SMALLER. An operator
 * cannot talk the script into spending past the warm ceiling by passing a big
 * number, because the ceiling is not a default to be overridden — it is the
 * line that keeps the bulk band (which feeds the trending feed) and the
 * interactive reserve (which serves users) intact.
 */
export function resolveRunBudget(args: {
  warmCeiling: number;
  spentToday: number;
  requestedBudget?: number | null;
}): RunBudget {
  const headroom = Math.max(0, args.warmCeiling - args.spentToday);
  const requested = args.requestedBudget;
  const budget =
    requested !== null && requested !== undefined
      ? Math.min(Math.max(0, requested), headroom)
      : headroom;
  return { headroom, budget, exhausted: headroom === 0 };
}

export interface BackfillPlan<T> {
  /** Rows this run will enqueue, in priority order. */
  readonly selected: readonly T[];
  /** Rows left for a later run. */
  readonly deferredCount: number;
  /** Upper bound on metered calls the selection implies. */
  readonly projectedCalls: number;
  /** How many rows the budget alone could afford. */
  readonly affordable: number;
}

/**
 * Take the head of an already-priority-ordered candidate list that fits inside
 * `budget` (and any explicit `--limit`).
 *
 * Order is the caller's responsibility and is never re-sorted here — the whole
 * value proposition of "highest-value first" is that value accrues from the
 * first minute, which only holds if truncation happens at the TAIL.
 */
export function planWarmBackfill<T>(args: {
  eligible: readonly T[];
  budget: number;
  limit?: number | null;
  callsPerRow?: number;
}): BackfillPlan<T> {
  const callsPerRow = args.callsPerRow ?? EXPECTED_CALLS_PER_TIKTOK_WARM;
  const affordable =
    callsPerRow > 0 ? Math.floor(args.budget / callsPerRow) : args.eligible.length;
  const cap = Math.min(
    affordable,
    args.limit === null || args.limit === undefined
      ? Number.POSITIVE_INFINITY
      : args.limit,
  );
  const selected = args.eligible.slice(0, Math.max(0, cap));
  return {
    selected,
    deferredCount: args.eligible.length - selected.length,
    projectedCalls: Math.ceil(selected.length * callsPerRow),
    affordable,
  };
}
