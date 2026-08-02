/**
 * Test helper (NOT a suite — vitest only collects `*.test.ts`).
 *
 * `GET /api/posts` stopped being one `findMany` on 2026-08-02: it now issues an
 * ACTIVE-phase leg and, with whatever row budget is left, a TERMINAL-phase leg,
 * then merges them (see the route's docblock — the single-query cap was
 * throwing away exactly the planner rows it existed to show). A test that stubs
 * `scheduledPost.findMany` with a flat `mockResolvedValue([...])` therefore
 * hands the SAME rows to both legs and sees every row twice.
 *
 * `plannerLegs(rows)` is the faithful stand-in: it honours the leg's
 * `creativePhase` filter and its `take`, so each fixture row is returned by
 * exactly one leg, exactly as Postgres would.
 */

interface PhaseFilter {
  in?: string[];
  notIn?: string[];
}

interface LegArgs {
  where?: { creativePhase?: PhaseFilter };
  take?: number;
}

/**
 * @param rows fixture rows; a row with no `creativePhase` is treated as
 *   `NOT_STARTED` (the schema default), i.e. it lands in the ACTIVE leg.
 */
export function plannerLegs<T>(rows: T[]): (args: LegArgs) => Promise<T[]> {
  return (args: LegArgs) => {
    const phase = args?.where?.creativePhase;
    const selected = rows.filter((r) => {
      const value = (r as { creativePhase?: string }).creativePhase ?? "NOT_STARTED";
      if (phase?.in) return phase.in.includes(value);
      if (phase?.notIn) return !phase.notIn.includes(value);
      return true;
    });
    return Promise.resolve(
      args?.take === undefined ? selected : selected.slice(0, args.take),
    );
  };
}
