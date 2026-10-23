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

import { sortPostsForMode } from "./post-sort";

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

/**
 * Where a row dropped on `overId` lands inside its section, in dnd-kit's own
 * terms: dragged DOWN (it sat above `overId`) it lands AFTER `overId`; dragged
 * UP, or arriving from another section, it lands BEFORE it. That is exactly
 * where `verticalListSortingStrategy` showed it during the drag.
 *
 * The old math always inserted before `overId`, so a drag down by one row was
 * a no-op and a longer drag down landed one row short.
 *
 * `sectionIds` is the section in display order (top first), dragged row
 * included when it is in this section. `overId` missing → tail.
 */
export function dropPlacement(
  sectionIds: ReadonlyArray<string>,
  draggedId: string,
  overId: string,
): { prevId: string | null; nextId: string | null; intent: string[]; after: boolean } {
  const from = sectionIds.indexOf(draggedId);
  const others = sectionIds.filter((id) => id !== draggedId);
  const overIdx = others.indexOf(overId);
  const after = overIdx >= 0 && from >= 0 && from <= overIdx;
  const insertAt = overIdx < 0 ? others.length : after ? overIdx + 1 : overIdx;
  const intent = [...others.slice(0, insertAt), draggedId, ...others.slice(insertAt)];
  return {
    prevId: insertAt > 0 ? intent[insertAt - 1] : null,
    nextId: insertAt + 1 < intent.length ? intent[insertAt + 1] : null,
    intent,
    after,
  };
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
 * Turn ONE globally-ordered run of rows into globally-monotonic sortOrders,
 * bucketed by (phase, campaignId) for persistence.
 *
 * This is the shared primitive behind BOTH flat-view writes — the drag-start
 * seed (`buildFlatCustomOrderSeed`) and the post-drop rebalance. The flat view
 * sorts GLOBALLY by `sortOrder DESC`, so any re-stamp has to be a single
 * descending run across the whole list; per-section arithmetic
 * (`(n-i)*REBALANCE_STEP` applied to each section separately, as
 * `buildCustomOrderSeed` and a plain `rebalanceSortOrders(sectionRows)` do)
 * hands two sections IDENTICAL rank sets, which tie and interleave.
 *
 * Persistence still happens per (phase, campaign) because that is the shape
 * `/api/posts/rebalance-sort-order` accepts. That stays valid because a
 * globally descending sequence is ALSO descending within every subset of
 * itself — each bucket receives its rows in the right relative order, only the
 * absolute numbers differ from what a per-section stamp would produce.
 *
 * EVERY bucket is returned, including one-row buckets: in a flat list a lone
 * row in its campaign is still globally comparable, so it needs a persisted
 * rank like any other. (The endpoint accepts a single-row batch for exactly
 * this reason — see its `sortOrders` schema.)
 *
 * Pure. `ordered` must already be in the on-screen order, top row first.
 */
export function buildGlobalRebalancePlan<P extends string>(
  ordered: ReadonlyArray<{
    readonly id: string;
    readonly phase: P;
    readonly campaignId: string | null;
  }>,
): CustomOrderSeed<P> {
  if (ordered.length === 0) return { byId: new Map(), sections: [] };

  // ONE descending run over the whole list, so `sortOrder DESC` reproduces
  // exactly what is on screen.
  const reseeded = rebalanceSortOrders(
    ordered.map((o) => ({ id: o.id, sortOrder: 0 })),
  );
  const byId = new Map<string, number>();
  for (const r of reseeded) byId.set(r.id, r.sortOrder);

  // Re-bucket into (phase, campaign) sections for persistence, preserving the
  // global ranks. Still descending inside each bucket — see docblock.
  const buckets = new Map<string, SeededSection<P>>();
  for (const o of ordered) {
    // "\u0000" as the delimiter, written as an ESCAPE not a raw byte: a raw
    // NUL makes grep skip the file and git call it binary (guarded by
    // lib/__tests__/no-nul-bytes-in-source.test.ts). It cannot occur inside a
    // phase name or a cuid, so `phase + campaignId` can never collide.
    const key = `${o.phase}\u0000${o.campaignId ?? ""}`;
    let section = buckets.get(key);
    if (!section) {
      section = { phase: o.phase, campaignId: o.campaignId, rows: [] };
      buckets.set(key, section);
    }
    section.rows.push({ id: o.id, sortOrder: byId.get(o.id)! });
  }

  return { byId, sections: Array.from(buckets.values()) };
}

/** One live planner row as the FLAT view sees it. */
export interface FlatLiveRow<P extends string> {
  readonly id: string;
  readonly phase: P;
  readonly campaignId: string | null;
  /** Used only as the display tiebreak, exactly as `sortPostsForMode` does. */
  readonly scheduledAt?: string | null;
  readonly sortOrder: number;
}

/**
 * The FLAT-view drop rebalance: what to write after a drop whose midpoint math
 * came back `needsRebalance`.
 *
 * The grouped path re-stamps ONE section with `(n-i)*REBALANCE_STEP`
 * ({@link rebalanceSortOrders}). Doing that in the flat view re-introduces the
 * cross-section rank collisions that {@link buildFlatCustomOrderSeed} exists to
 * prevent — two sections get the same numbers, the global `sortOrder DESC` sort
 * ties, and the list re-scrambles a beat after the drop landed. So the flat
 * rebalance is derived across the WHOLE list.
 *
 * `live` is every real row currently in client state (the dragged row already
 * carrying its optimistic post-drop `sortOrder`). The order is taken from
 * `sortPostsForMode(live, "custom")` — literally what renders the flat list —
 * with the dragged row lifted out and re-inserted immediately ABOVE `overId`
 * (or BELOW it when `placeAfter`, a drag down).
 * That is INTENT order rather than sortOrder order on purpose: a `gap<=1` drop
 * can produce a DUPLICATE rank whose sorted position is ambiguous, and a stable
 * sort would then preserve the pre-drop order and re-code the wrong sequence
 * (Codex pass-2 P1.A, applied globally instead of per-section).
 *
 * Returns `{ byId, sections }` like the seeds do: `byId` for the optimistic
 * local write, `sections` for the per-(phase, campaign) POSTs.
 *
 * Pure. Returns an empty plan when `draggedId` is not in `live`.
 */
export function buildFlatDropRebalancePlan<P extends string>(
  live: ReadonlyArray<FlatLiveRow<P>>,
  draggedId: string,
  overId: string,
  /** True when the drop lands BELOW `overId` (a drag down; see `dropPlacement`). */
  placeAfter = false,
  /**
   * How the view orders `live`, top first. Default: the flat list
   * (`sortPostsForMode(…, "custom")`). The grouped view passes its deal-group
   * order (`compareGroupedPosts`), with `live` scoped to that group.
   */
  displayOrder: (rows: ReadonlyArray<FlatLiveRow<P>>) => FlatLiveRow<P>[] = (rows) =>
    sortPostsForMode(rows, "custom"),
): CustomOrderSeed<P> {
  const dragged = live.find((r) => r.id === draggedId);
  if (!dragged) return { byId: new Map(), sections: [] };

  const displayedOrder = displayOrder(live);
  const withoutDragged = displayedOrder.filter((r) => r.id !== draggedId);
  const overIndex = withoutDragged.findIndex((r) => r.id === overId);
  // overId missing (raced out of the list) → the TAIL, the same fallback as
  // `dropPlacement`, so the optimistic midpoint and this rebalance agree.
  const insertAt =
    overIndex < 0 ? withoutDragged.length : placeAfter ? overIndex + 1 : overIndex;

  const intentOrdered = [
    ...withoutDragged.slice(0, insertAt),
    dragged,
    ...withoutDragged.slice(insertAt),
  ];

  return buildGlobalRebalancePlan(
    intentOrdered.map((r) => ({
      id: r.id,
      phase: r.phase,
      campaignId: r.campaignId,
    })),
  );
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
/**
 * The FLAT-view seed. Same job as `buildCustomOrderSeed`, different arithmetic,
 * and the difference is load-bearing.
 *
 * ── WHY THIS EXISTS ────────────────────────────────────────────────────────
 * `buildCustomOrderSeed` re-stamps each (phase, campaign) section INDEPENDENTLY,
 * so two sections both get `(n-i)*10000` and their ranks COLLIDE. That is
 * correct in the grouped view, where sections are rendered separately and only
 * within-section order is ever compared. It is wrong in the flat view, which
 * sorts GLOBALLY by `sortOrder DESC` (`post-sort.ts`): the colliding ranks tie
 * and interleave, so merely GRABBING a row — before any drop — visibly
 * scrambled the list:
 *
 *   displayed:      B3 B2 B1 A3 A2 A1
 *   per-section:    A3=30000 A2=20000 A1=10000  B3=30000 B2=20000 B1=10000
 *   global sort →   A3 B3 A2 B2 A1 B1        ← not what was on screen
 *
 * One global descending run fixes it, and — this is why persistence still
 * works — a globally descending sequence is ALSO descending within every
 * subset of itself. So each (phase, campaign) section still receives rows in
 * the correct relative order and can be persisted exactly as before; only the
 * absolute numbers differ.
 *
 * Sections of one row ARE persisted here, unlike the grouped seed. They used to
 * be filtered out because `/api/posts/rebalance-sort-order` rejected batches of
 * fewer than 2 ids — reasoning that holds for the grouped model and fails for
 * the flat one. A lone row in its campaign is globally comparable in a flat
 * list, so a rank that lives only in client `byId` is erased by the next
 * /api/posts poll (15s) and the row visibly jumps to an arbitrary slot. The
 * endpoint now accepts a single-row batch; see {@link buildGlobalRebalancePlan}.
 */
export function buildFlatCustomOrderSeed<P extends string>(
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
  // 1. Collect every real row in DISPLAY order, remembering its section.
  const ordered: { id: string; phase: P; campaignId: string | null }[] = [];
  for (const phaseGroup of displayed) {
    for (const brand of phaseGroup.brandGroups) {
      for (const post of brand.posts) {
        if (isPlaceholder(post.id)) continue;
        ordered.push({
          id: post.id,
          phase: phaseGroup.phase,
          campaignId: post.campaignId ?? null,
        });
      }
    }
  }
  // 2. ONE descending run over the whole list plus per-(phase, campaign)
  //    buckets, so `sortOrder DESC` reproduces exactly what is on screen and
  //    EVERY row — including a lone row in its campaign — is persisted.
  return buildGlobalRebalancePlan(ordered);
}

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
