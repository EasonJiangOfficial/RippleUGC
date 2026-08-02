/**
 * The canonical WIRE order of `GET /api/posts`.
 *
 * The route used to be a single `findMany` whose `orderBy` WAS the wire order.
 * It is now two capped legs (active phases first, terminal POSTED rows only
 * with the budget left over — see the route's docblock for why), so the merged
 * list has to be re-sorted in JS. This comparator is that merge step, and it
 * must reproduce the route's `orderBy` EXACTLY:
 *
 *     ORDER BY "sortOrder" DESC, "scheduledAt" ASC, "id" ASC
 *
 * Hardening #9 (see app/api/posts/route.ts): `sortOrder` collides routinely
 * (computeSortOrder concedes duplicates when the gap is tight) and
 * `scheduledAt` collides whenever two posts share a slot, so the `id` tiebreak
 * is what makes the order deterministic between two otherwise-identical polls.
 * The planner's drag-and-drop rebalance depends on that determinism — drop a
 * key here and rows jitter mid-drag.
 *
 * NOTE the direction difference that trips people up: the WIRE order is
 * `scheduledAt ASC`, while `lib/planner/grouping.ts` re-sorts each rendered
 * brand group `scheduledAt DESC`. Both are deliberate and long-standing; this
 * file mirrors the SERVER, not the renderer.
 */

/** The subset of a row the wire comparator reads. */
export interface PlannerWireRow {
  id: string;
  /** Prisma column is `Int @default(0)`, non-null; `??` guards mocks. */
  sortOrder?: number | null;
  scheduledAt: Date | string;
}

function timeOf(value: Date | string): number {
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

/**
 * `sortOrder DESC, scheduledAt ASC, id ASC` — the exact chain the route's
 * Prisma `orderBy` encodes.
 */
export function comparePlannerWireOrder(
  a: PlannerWireRow,
  b: PlannerWireRow,
): number {
  const sa = a.sortOrder ?? 0;
  const sb = b.sortOrder ?? 0;
  if (sa !== sb) return sb - sa;
  const ta = timeOf(a.scheduledAt);
  const tb = timeOf(b.scheduledAt);
  if (ta !== tb) return ta - tb;
  return a.id.localeCompare(b.id);
}
