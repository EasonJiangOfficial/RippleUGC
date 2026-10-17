/**
 * The viewer's own ORDER of UGC deal groups on the planner (owner, 2026-10-17:
 * "I need to be able to move around the different ugc deals and reorder them").
 *
 * ONE global order per viewer, applied inside every phase section, so a deal
 * sits at the same relative position under every heading. It is a VIEW
 * preference: it lives in localStorage only, never on a post, never on the
 * server. A deal not yet in the saved order (new, or never moved) renders
 * after the ordered ones, in today's default order (`groupPosts`: by label).
 *
 * Storage: `planner-deal-order-v1:<scope>` = JSON string[] of brand-group keys
 * (`brandGroupKey`: brandId ?? campaignId ?? "uncategorized").
 */

import type { BrandGroup } from "./grouping";
import {
  readStoredStringArray,
  scopedStorageKey,
  writeStoredStringArray,
} from "./collapse-state";

export const DEAL_ORDER_STORAGE_KEY = "planner-deal-order-v1";

/**
 * Kept keys cap. A deal that vanished (archived, every post deleted) keeps its
 * slot so it comes back where it was; the cap stops that list growing forever.
 */
export const DEAL_ORDER_MAX_KEYS = 300;

export function readDealOrder(scope?: string | null): string[] {
  const stored = readStoredStringArray(
    scopedStorageKey(DEAL_ORDER_STORAGE_KEY, scope),
  );
  if (!stored) return [];
  return [...new Set(stored)].slice(0, DEAL_ORDER_MAX_KEYS);
}

export function writeDealOrder(
  order: ReadonlyArray<string>,
  scope?: string | null,
): void {
  writeStoredStringArray(
    scopedStorageKey(DEAL_ORDER_STORAGE_KEY, scope),
    order.slice(0, DEAL_ORDER_MAX_KEYS),
  );
}

/**
 * Brand groups in the saved order. Stable: unknown keys keep their incoming
 * (default) order after every known one. Returns the SAME array when the order
 * is empty, so memo consumers do not re-render for nothing.
 */
export function applyDealOrder<T extends Pick<BrandGroup, "key">>(
  groups: ReadonlyArray<T>,
  order: ReadonlyArray<string>,
): T[] {
  if (order.length === 0) return groups as T[];
  const rank = new Map<string, number>();
  order.forEach((k, i) => rank.set(k, i));
  return groups
    .map((g, i) => ({ g, i, r: rank.get(g.key) ?? Infinity }))
    .sort((a, b) => (a.r === b.r ? a.i - b.i : a.r - b.r))
    .map((x) => x.g);
}

/**
 * Every deal on the board in the order the board renders untouched deals:
 * by label, the same comparator `groupPosts` uses inside each phase. NOT
 * first-appearance order across phases — a deal seen first in an early phase
 * would otherwise jump ahead of its label neighbours in every later phase the
 * first time the viewer moves anything (`moveDeal` writes this order down).
 */
export function defaultDealKeys(
  phaseGroups: ReadonlyArray<{
    brandGroups: ReadonlyArray<Pick<BrandGroup, "key" | "label">>;
  }>,
): string[] {
  const byKey = new Map<string, string>();
  for (const g of phaseGroups)
    for (const b of g.brandGroups) if (!byKey.has(b.key)) byKey.set(b.key, b.label);
  return [...byKey]
    .sort((a, b) => a[1].localeCompare(b[1]))
    .map(([key]) => key);
}

/**
 * Move `dragged` next to `target` in the GLOBAL order: after it when moving
 * down, before it when moving up. Positioning relative to the target (not by
 * index) is what keeps one order coherent across sections that each show a
 * different subset of deals.
 *
 * `allKeys` is every deal currently on the board in default order
 * (`defaultDealKeys`); any of them
 * missing from `order` are appended first, so the move has a full list to act
 * on and the result writes every visible deal's position down.
 */
export function moveDeal(
  order: ReadonlyArray<string>,
  allKeys: ReadonlyArray<string>,
  dragged: string,
  target: string,
  placeAfter: boolean,
): string[] {
  if (dragged === target) return [...order];
  const base = [...order];
  const seen = new Set(base);
  for (const k of allKeys) if (!seen.has(k)) { base.push(k); seen.add(k); }
  for (const k of [dragged, target]) if (!seen.has(k)) { base.push(k); seen.add(k); }
  const without = base.filter((k) => k !== dragged);
  const at = without.indexOf(target) + (placeAfter ? 1 : 0);
  without.splice(at, 0, dragged);
  return without;
}

/**
 * Keyboard move within one section: swap past the neighbour above / below.
 * Null at the edge, so the caller can no-op.
 */
export function moveDealByStep(
  order: ReadonlyArray<string>,
  allKeys: ReadonlyArray<string>,
  sectionKeys: ReadonlyArray<string>,
  dragged: string,
  step: -1 | 1,
): string[] | null {
  const i = sectionKeys.indexOf(dragged);
  const target = sectionKeys[i + step];
  if (i < 0 || target === undefined) return null;
  return moveDeal(order, allKeys, dragged, target, step === 1);
}
