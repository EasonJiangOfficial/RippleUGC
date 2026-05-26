/**
 * Collapse-state persistence for the Notion-style post planner.
 *
 * Each row in the two-level structure has a unique key:
 *   - Phase row:   "phase:FILMING"
 *   - Brand row:   "brand:FILMING:<brandGroupKey>"
 *
 * STORAGE MODEL: a single Set<string> of keys that have "deviated from
 * default". Defaults are:
 *   - Active phases (NOT_STARTED / FILMING / EDITING / FEEDBACK) → expanded
 *   - Terminal phases (POSTED) → collapsed
 *   - Brand groups → expanded
 *
 * If a key is in the set, the row is rendered with the opposite of its
 * default. This means a fresh user with no localStorage sees the right
 * defaults, AND the set stays small for typical usage.
 *
 * Storage key is bumped to v2 to invalidate the legacy PostStatus-based
 * deviation set — the old "status:SCHEDULED" keys would all read as
 * "deviated from default" against the new phase axis, silently flipping
 * every section to its non-default state on first load for existing users.
 */

import { ACTIVE_PHASES, type CreativePhase } from "./creative-phase";

const STORAGE_KEY = "planner-table-deviations-v2";

/**
 * Storage key for FIX 3 — "Show all" per (phase, brandGroupKey).
 * Separate from the deviation set so the existing expand/collapse
 * semantics aren't muddied. Default for every brand group is
 * collapsed-to-first-10; presence in this set means "user clicked
 * Show all, render every row".
 */
const SHOW_ALL_STORAGE_KEY = "planner-table-show-all-v1";

/** Cap before the per-brand row list is truncated and the "Show all" link appears. */
export const ROW_LIMIT_PER_BRAND = 10;

// ─── Key builders ───────────────────────────────────────────────────────────

export function phaseKey(phase: CreativePhase): string {
  return `phase:${phase}`;
}

export function brandKey(phase: CreativePhase, brandGroupKey: string): string {
  return `brand:${phase}:${brandGroupKey}`;
}

// ─── Storage helpers ────────────────────────────────────────────────────────

export function readDeviationSet(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    const out = new Set<string>();
    for (const v of parsed) {
      if (typeof v === "string") out.add(v);
    }
    return out;
  } catch {
    return new Set();
  }
}

export function writeDeviationSet(deviations: ReadonlySet<string>): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([...deviations]),
    );
  } catch {
    /* localStorage unavailable */
  }
}

// ─── Default lookup ─────────────────────────────────────────────────────────

/** Whether a phase group defaults to expanded (true) or collapsed (false). */
export function phaseDefaultExpanded(phase: CreativePhase): boolean {
  return ACTIVE_PHASES.has(phase);
}

/** Brand groups always default to expanded. */
export function brandDefaultExpanded(): boolean {
  return true;
}

// ─── Resolution helpers ─────────────────────────────────────────────────────

export function isPhaseExpanded(
  phase: CreativePhase,
  deviations: ReadonlySet<string>,
): boolean {
  const def = phaseDefaultExpanded(phase);
  const deviated = deviations.has(phaseKey(phase));
  return deviated ? !def : def;
}

export function isBrandExpanded(
  phase: CreativePhase,
  groupKey: string,
  deviations: ReadonlySet<string>,
): boolean {
  const def = brandDefaultExpanded();
  const deviated = deviations.has(brandKey(phase, groupKey));
  return deviated ? !def : def;
}

/**
 * Immutable toggle — returns a NEW Set. Caller is expected to call
 * `writeDeviationSet(next)` and update state with `next`.
 */
export function toggleKey(
  current: ReadonlySet<string>,
  key: string,
): Set<string> {
  const next = new Set(current);
  if (next.has(key)) {
    next.delete(key);
  } else {
    next.add(key);
  }
  return next;
}

export function togglePhaseKey(
  phase: CreativePhase,
  current: ReadonlySet<string>,
): Set<string> {
  return toggleKey(current, phaseKey(phase));
}

export function toggleBrandKey(
  phase: CreativePhase,
  groupKey: string,
  current: ReadonlySet<string>,
): Set<string> {
  return toggleKey(current, brandKey(phase, groupKey));
}

// ─── FIX 3 — Show all (per-brand row-limit override) ───────────────────────

/**
 * Key for a brand's "Show all" expansion state. Independent from the
 * collapse deviation set so the two affordances can't accidentally
 * collide on each other's defaults.
 */
export function showAllKey(phase: CreativePhase, groupKey: string): string {
  return `${phase}:${groupKey}`;
}

/** Read persisted "Show all" keys from localStorage. Empty set on SSR. */
export function readShowAllSet(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(SHOW_ALL_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    const out = new Set<string>();
    for (const v of parsed) {
      if (typeof v === "string") out.add(v);
    }
    return out;
  } catch {
    return new Set();
  }
}

/** Persist the "Show all" set. No-op on SSR / inaccessible storage. */
export function writeShowAllSet(set: ReadonlySet<string>): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      SHOW_ALL_STORAGE_KEY,
      JSON.stringify([...set]),
    );
  } catch {
    /* localStorage unavailable */
  }
}

/** Returns true when the (phase, brand) section should render every row. */
export function isShowAll(
  phase: CreativePhase,
  groupKey: string,
  set: ReadonlySet<string>,
): boolean {
  return set.has(showAllKey(phase, groupKey));
}

/**
 * Immutable toggle for "Show all". Returns a NEW Set so the caller can
 * compare references to detect changes.
 */
export function toggleShowAll(
  phase: CreativePhase,
  groupKey: string,
  current: ReadonlySet<string>,
): Set<string> {
  return toggleKey(current, showAllKey(phase, groupKey));
}
