/**
 * Selection-state helpers for the finances bulk-select UI.
 *
 * The finances page lets users:
 *   1. Click an individual payment amount → opens PaymentControlModal (primary flow).
 *   2. Tick a per-row checkbox → bulk-apply the same modal actions to many
 *      rows at once via the selection summary bar.
 *
 * These helpers are pure / immutable — every operation returns a NEW Set
 * (never mutates the input) so React state updates work correctly and unit
 * tests can exercise the production code paths verbatim.
 */

/**
 * The bulk actions exposed in the selection summary bar.
 *
 *  - "default": reset selected rows to the campaign-computed amount (clears
 *    any custom override and un-ignores). Mirrors the modal's "Reset to
 *    default" button applied across many rows.
 *  - "ignore":  flag selected rows as excludeFromEarnings = true. Mirrors
 *    the modal's "Ignore payment" toggle.
 *  - "unignore": clear excludeFromEarnings on selected rows (without
 *    touching any payment override). Useful when a creator wants to bring
 *    several previously-ignored rows back into their totals.
 *  - "setCustomPrice": stamp a single custom dollar amount onto every
 *    selected row (and un-ignore them — setting a price implies you want
 *    the row to count). Mirrors the modal's "Set payment amount" input
 *    applied across many rows. Requires an `amount` companion arg.
 */
export type FinancesBulkAction =
  | "default"
  | "ignore"
  | "unignore"
  | "setCustomPrice";

/**
 * Tri-state for the header / master checkbox. The component renders:
 *   - "none" → unchecked
 *   - "all"  → checked
 *   - "some" → indeterminate (a partial selection of visible rows)
 */
export type FinancesCheckboxState = "none" | "some" | "all";

/** Toggle a single id in the selection set. Returns a new Set. */
export function toggleSelection(
  current: ReadonlySet<string>,
  id: string,
): Set<string> {
  const next = new Set(current);
  if (next.has(id)) {
    next.delete(id);
  } else {
    next.add(id);
  }
  return next;
}

/**
 * Select every id in `visibleIds`. Existing entries that aren't visible are
 * preserved — this means filtering/sorting won't accidentally drop a
 * selection the user made earlier.
 */
export function selectAll(
  current: ReadonlySet<string>,
  visibleIds: readonly string[],
): Set<string> {
  const next = new Set(current);
  for (const id of visibleIds) next.add(id);
  return next;
}

/**
 * Deselect every id in `visibleIds`. Mirrors `selectAll` — preserves
 * out-of-view selections.
 */
export function deselectAll(
  current: ReadonlySet<string>,
  visibleIds: readonly string[],
): Set<string> {
  const next = new Set(current);
  for (const id of visibleIds) next.delete(id);
  return next;
}

/**
 * The next selection after the user clicks the header / master checkbox.
 *
 * ── WHY THIS IS A FUNCTION AND NOT AN `if` IN THE JSX ──────────────────────
 * The finances master checkbox shipped with a bug that made it impossible to
 * clear a selection on any account with more than `maxSelection` visible rows.
 * The handler branched on the DOM's `ev.target.checked`, which is bound to
 * `getMasterCheckboxState(...) === "all"` — and "all" is UNREACHABLE once
 * `visibleIds.length > maxSelection`, because selecting caps at `maxSelection`
 * and therefore lands on "some". "some" renders the box unchecked (plus
 * `indeterminate`), so the browser flipped it unchecked → checked on EVERY
 * click, the handler took the select branch every time, and the box appeared
 * permanently stuck. The user-visible symptom was "clicking it a second time
 * doesn't deselect."
 *
 * The decision therefore has to be driven by the tri-state, never by the DOM
 * checkbox, and it lives here so a unit test can pin it.
 *
 * Semantics (the Gmail convention): nothing selected → select; anything
 * selected, partial OR full → clear. That guarantees the control is always
 * toggleable regardless of how the cap interacts with the visible count.
 *
 * `maxSelection` clamps BOTH the visible slice and the merged total —
 * `selectAll` deliberately preserves out-of-view selections, so a merge can
 * exceed the cap even when the slice didn't.
 */
export function nextSelectionForMasterToggle(
  state: FinancesCheckboxState,
  current: ReadonlySet<string>,
  visibleIds: readonly string[],
  maxSelection: number,
): Set<string> {
  if (state !== "none") return deselectAll(current, visibleIds);

  const merged = selectAll(current, visibleIds.slice(0, maxSelection));
  return merged.size > maxSelection
    ? new Set(Array.from(merged).slice(0, maxSelection))
    : merged;
}

/** Drop every selection. */
export function clearSelection(): Set<string> {
  return new Set();
}

/**
 * Resolve the header-checkbox tri-state for the currently visible rows.
 * Empty `visibleIds` → "none" (so the master checkbox renders unchecked
 * when the table is filtered to zero rows).
 */
export function getMasterCheckboxState(
  selected: ReadonlySet<string>,
  visibleIds: readonly string[],
): FinancesCheckboxState {
  if (visibleIds.length === 0) return "none";
  let count = 0;
  for (const id of visibleIds) {
    if (selected.has(id)) count++;
  }
  if (count === 0) return "none";
  if (count === visibleIds.length) return "all";
  return "some";
}

/**
 * Build the request body for /api/finances/post-payment PATCH that applies
 * a bulk action to a single row. We reuse the per-row endpoint (called in
 * Promise.all from the client) so there's exactly one source of truth for
 * payment edits.
 */
export interface BulkActionRequestBody {
  earningId: string;
  /**
   * The deal the row is paid under (the finances row's campaignId). For a
   * cross-platform group the server writes ONLY that deal's copies, and a
   * group spanning two deals is refused (409) without it.
   */
  campaignId?: string;
  ignorePayment?: boolean;
  paymentOverride?: number | null;
}

export function buildBulkActionBody(
  action: FinancesBulkAction,
  earningId: string,
  amount?: number,
  campaignId?: string | null,
): BulkActionRequestBody {
  // Every verb carries the row's OWN deal when it has one (never omitted
  // into a shared value; null/undefined is simply left out).
  const deal = campaignId ? { campaignId } : {};
  switch (action) {
    case "default":
      // Mirror PaymentControlModal "Reset to default" — un-ignore + clear
      // any custom override. The server interprets `null` as "clear".
      return {
        earningId,
        ...deal,
        ignorePayment: false,
        paymentOverride: null,
      };
    case "ignore":
      return { earningId, ...deal, ignorePayment: true };
    case "unignore":
      return { earningId, ...deal, ignorePayment: false };
    case "setCustomPrice": {
      // Mirror PaymentControlModal "Save" with a typed amount — stamp the
      // custom override and un-ignore (setting a price implies you want
      // the row to count). Throws loudly if the caller forgot `amount`;
      // a silent default would corrupt the user's totals.
      if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) {
        throw new Error(
          "setCustomPrice requires a non-negative finite amount",
        );
      }
      return {
        earningId,
        ...deal,
        ignorePayment: false,
        paymentOverride: Math.round(amount * 100) / 100,
      };
    }
  }
}

/**
 * Split a bulk selection into the ids that may be mutated and the ids that must
 * be SKIPPED because a BRAND set their payout (money-safety F6).
 *
 * Group/standalone pay reads a brand override as authoritative, and every bulk
 * verb EXCEPT "unignore" (ignore / default-reset / setCustomPrice) would erase
 * or overwrite that amount — the server 403s each such row, so a mixed batch
 * reports a confusing partial failure. Drop brand-locked rows from the batch
 * client-side instead. "unignore" only RESTORES a brand-decided payout (never
 * contradicts it), so brand-locked rows stay IN for that action.
 *
 * Pure — the server 403 remains the authoritative gate; this is UX only.
 */
export function partitionBulkTargetsByBrandLock(
  ids: readonly string[],
  brandLockedIds: ReadonlySet<string>,
  action: FinancesBulkAction,
): { allowed: string[]; blocked: string[] } {
  if (action === "unignore") {
    return { allowed: [...ids], blocked: [] };
  }
  const allowed: string[] = [];
  const blocked: string[] = [];
  for (const id of ids) {
    if (brandLockedIds.has(id)) blocked.push(id);
    else allowed.push(id);
  }
  return { allowed, blocked };
}

/**
 * Human-readable label for each bulk action — keeps the page component
 * free of switch statements and makes the labels test-checkable.
 */
export function bulkActionLabel(action: FinancesBulkAction): string {
  switch (action) {
    case "default":
      return "Use default pay";
    case "ignore":
      return "Ignore";
    case "unignore":
      return "Un-ignore";
    case "setCustomPrice":
      return "Set custom price";
  }
}
