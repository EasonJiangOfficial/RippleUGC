/**
 * Sort-order math for the planner's drag-and-drop reorder (FIX 4).
 *
 * Strategy — fractional indexing with integer steps:
 *   - Each row carries an Int `sortOrder` (see schema.prisma / migration
 *     20260524_scheduled_post_sort_order).
 *   - Section render is `ORDER BY sortOrder DESC` so higher numbers
 *     visually appear at the top.
 *   - On reorder the client picks the MIDPOINT between the two adjacent
 *     rows' sortOrders. That keeps the move O(1) on the wire — no
 *     sibling rewrites required.
 *   - When midpoints get tight (|prev - next| < REBALANCE_GAP) the
 *     section batch-rebalances to a clean integer sequence (10000,
 *     20000, 30000, …) and re-PATCHes every row in one shot via
 *     POST /api/posts/rebalance-sort-order.
 *
 * Pure module — no I/O, no React, no fetch. The UI consumes
 * `computeSortOrder` for single drops and `rebalanceSortOrders` when the
 * caller has detected an over-tight gap.
 *
 * Edge cases handled:
 *   - Drop at the top  → caller passes `prev = null`, `next = head row`.
 *     Returns `next.sortOrder + STEP`.
 *   - Drop at bottom   → caller passes `prev = tail row`, `next = null`.
 *     Returns `prev.sortOrder - STEP` (floor-clamped to 1).
 *   - Drop into empty  → caller passes both null. Returns INITIAL_TOP.
 *   - Tight midpoint   → returns the midpoint anyway BUT also sets the
 *     `needsRebalance` flag so the UI knows to follow up with a batch
 *     rebalance after the optimistic move lands.
 */

/** Default gap between siblings on a fresh rebalance. */
export const REBALANCE_STEP = 10_000;

/** When the gap between neighbours drops below this, schedule a rebalance. */
export const REBALANCE_THRESHOLD = 2;

/** sortOrder value for the first row in a brand-new (empty) section. */
export const INITIAL_TOP_SORT_ORDER = 1_000_000;

/** Hard upper bound — keep well below INT32 max for headroom. */
export const MAX_SORT_ORDER = 2_000_000_000;

/** Lower bound — sortOrder = 0 is the sentinel "needs backfill" value. */
export const MIN_SORT_ORDER = 1;

export interface SortOrderRow {
  readonly id: string;
  readonly sortOrder: number;
}

export interface ComputeSortOrderResult {
  /** The new sortOrder for the dropped row. Always an integer. */
  readonly sortOrder: number;
  /**
   * True when the neighbours' gap was below `REBALANCE_THRESHOLD` and
   * the caller should trigger a follow-up batch rebalance. The returned
   * `sortOrder` is still valid for the immediate optimistic write — the
   * rebalance is best-effort cleanup, not a correctness requirement.
   */
  readonly needsRebalance: boolean;
}

/**
 * Compute the sortOrder for a row dropped between `prev` and `next`.
 *
 * @param prev  Sibling immediately above the drop point, or null when
 *              the row was dropped at the section head.
 * @param next  Sibling immediately below the drop point, or null when
 *              the row was dropped at the section tail.
 */
export function computeSortOrder(
  prev: SortOrderRow | null,
  next: SortOrderRow | null,
): ComputeSortOrderResult {
  // Empty section — first row drops into INITIAL_TOP.
  if (!prev && !next) {
    return { sortOrder: INITIAL_TOP_SORT_ORDER, needsRebalance: false };
  }

  // Drop at the top of the section — return prev's value + STEP.
  // (Section render is DESC, so the "top" row has the LARGEST sortOrder.
  // Therefore the row above the head conceptually has next.sortOrder +
  // STEP. When called with prev=null, next is the current head.)
  if (!prev && next) {
    const candidate = next.sortOrder + REBALANCE_STEP;
    return {
      sortOrder: Math.min(MAX_SORT_ORDER, candidate),
      needsRebalance: candidate >= MAX_SORT_ORDER,
    };
  }

  // Drop at the bottom — prev is the tail row. New row sits below.
  if (prev && !next) {
    const candidate = prev.sortOrder - REBALANCE_STEP;
    return {
      sortOrder: Math.max(MIN_SORT_ORDER, candidate),
      needsRebalance: candidate <= MIN_SORT_ORDER,
    };
  }

  // Both neighbours present — pick the midpoint. Because the list is
  // sorted DESC, prev.sortOrder > next.sortOrder. Guard against the
  // pathological case where the data is mis-ordered (prev <= next).
  const a = Math.max(prev!.sortOrder, next!.sortOrder);
  const b = Math.min(prev!.sortOrder, next!.sortOrder);
  const gap = a - b;

  // Codex pass-1 P1.3: a gap of 0 or 1 means there is no INTEGER value
  // strictly between `a` and `b`. Picking `a` or `b` would create a
  // duplicate sortOrder in the section — the very situation the
  // rebalance is meant to fix. Return the midpoint anyway (any clamped
  // value still passes the zod min/max gates) AND set needsRebalance
  // so the caller MUST follow up with a batch rebalance before the
  // next drop in this section. We still pick a unique-ish value by
  // adding +1 to `b` when there's a 1-unit gap, accepting one possible
  // duplicate transient that the immediate rebalance will erase.
  if (gap <= 1) {
    // gap=0 → a===b → midpoint collides with both neighbours.
    // gap=1 → no integer strictly between a and b.
    // Either way, the next-drop will trip needsRebalance again until
    // the section is rebalanced. The chosen value is a best-effort
    // placeholder that the rebalance immediately overwrites.
    return {
      sortOrder: Math.min(MAX_SORT_ORDER, Math.max(MIN_SORT_ORDER, b)),
      needsRebalance: true,
    };
  }

  const midpoint = Math.floor((a + b) / 2);
  return {
    // gap >= 2 here (the gap<=1 branch above caught the tightest cases).
    // REBALANCE_THRESHOLD is the boundary below which the section is
    // considered too tight: any gap at or below it schedules a follow-up
    // batch rebalance, even though the immediate midpoint write is still
    // a valid unique value. Without this, a section that has compressed
    // to gap=2 would never schedule cleanup and silently approach the
    // gap=1 collision regime.
    sortOrder: midpoint,
    needsRebalance: gap <= REBALANCE_THRESHOLD,
  };
}

/**
 * Rebalance a section to clean integer steps. Returns a NEW array of
 * `{id, sortOrder}` pairs in the input order; the caller is expected to
 * POST these to /api/posts/rebalance-sort-order and apply them
 * optimistically in local state.
 *
 * The first item gets `rows.length * REBALANCE_STEP` (largest, top of
 * DESC sort), the last item gets `REBALANCE_STEP`. This preserves the
 * caller-supplied order — passes through the visual order the user
 * already sees in the DOM.
 */
export function rebalanceSortOrders(
  rows: ReadonlyArray<SortOrderRow>,
): SortOrderRow[] {
  const n = rows.length;
  if (n === 0) return [];
  const out: SortOrderRow[] = new Array(n);
  // Highest sortOrder at index 0 (top of DESC list), descending step.
  for (let i = 0; i < n; i++) {
    const value = (n - i) * REBALANCE_STEP;
    out[i] = { id: rows[i].id, sortOrder: value };
  }
  return out;
}

/**
 * Move helper: takes a section's current rows (in display order),
 * returns the rows after the drag with the moved item in its new slot.
 *
 * Pure — does NOT mutate `rows` and does NOT compute sortOrders. Use
 * `computeSortOrder(prev, next)` on the result to derive the moved
 * row's new sortOrder.
 *
 * If `fromIndex` or `toIndex` are out of bounds the input is returned
 * verbatim.
 */
export function moveRow<T extends { readonly id: string }>(
  rows: ReadonlyArray<T>,
  fromIndex: number,
  toIndex: number,
): T[] {
  if (
    fromIndex < 0 ||
    fromIndex >= rows.length ||
    toIndex < 0 ||
    toIndex >= rows.length ||
    fromIndex === toIndex
  ) {
    return [...rows];
  }
  const out = [...rows];
  const [moved] = out.splice(fromIndex, 1);
  out.splice(toIndex, 0, moved);
  return out;
}

/** One section that needs its sortOrder re-stamped to match the display. */
export interface SeededSection<P extends string> {
  readonly phase: P;
  readonly campaignId: string | null;
  readonly rows: SortOrderRow[];
}

/** Result of {@link buildCustomOrderSeed}. */
export interface CustomOrderSeed<P extends string> {
  /** postId → new sortOrder, for the optimistic local `setPosts`. */
  readonly byId: Map<string, number>;
  /** Per-(phase, campaign) batches to POST to /rebalance-sort-order. */
  readonly sections: SeededSection<P>[];
}

/**
 * Seed the manual ("custom") sortOrder from the order the user is CURRENTLY
 * looking at, so flipping a date sort → custom produces NO visual jump.
 *
 * Custom mode renders strictly by `sortOrder DESC`, so to reproduce a
 * date-sorted view we walk it IN DISPLAY ORDER and, per (phase, campaignId)
 * section, re-stamp descending sortOrders via {@link rebalanceSortOrders}
 * (index 0 = top of the list = largest value). The caller applies `byId`
 * optimistically and POSTs each `sections` entry to persist.
 *
 * Pure. Placeholder rows (per `isPlaceholder`) never get a sortOrder. Sections
 * with <2 real rows are skipped — a lone row needs no explicit order, and
 * re-stamping it would be a wasted write.
 *
 * @param displayed sections in the EXACT order they are shown on screen
 * @param isPlaceholder predicate marking synthetic backlog/placeholder rows
 */
export function buildCustomOrderSeed<P extends string>(
  displayed: ReadonlyArray<{
    readonly phase: P;
    readonly brandGroups: ReadonlyArray<{
      readonly posts: ReadonlyArray<{
        readonly id: string;
        readonly campaignId?: string | null;
      }>;
    }>;
  }>,
  isPlaceholder: (id: string) => boolean,
): CustomOrderSeed<P> {
  const byId = new Map<string, number>();
  const sections: SeededSection<P>[] = [];

  for (const phaseGroup of displayed) {
    // One campaign → one brand group, but bucket defensively by campaignId so
    // the uncategorised (null) bucket and any shared id never cross sections.
    const idsByCampaign = new Map<string | null, string[]>();
    for (const brand of phaseGroup.brandGroups) {
      for (const post of brand.posts) {
        if (isPlaceholder(post.id)) continue;
        const cid = post.campaignId ?? null;
        const list = idsByCampaign.get(cid);
        if (list) list.push(post.id);
        else idsByCampaign.set(cid, [post.id]);
      }
    }
    for (const [campaignId, ids] of idsByCampaign) {
      if (ids.length < 2) continue;
      const reseeded = rebalanceSortOrders(ids.map((id) => ({ id, sortOrder: 0 })));
      for (const r of reseeded) byId.set(r.id, r.sortOrder);
      sections.push({ phase: phaseGroup.phase, campaignId, rows: reseeded });
    }
  }

  return { byId, sections };
}
