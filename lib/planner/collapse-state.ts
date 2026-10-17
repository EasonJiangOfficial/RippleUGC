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

export const DEVIATIONS_STORAGE_KEY = "planner-table-deviations-v2";

/**
 * Storage key for FIX 3 — "Show all" per (phase, brandGroupKey).
 * Separate from the deviation set so the existing expand/collapse
 * semantics aren't muddied. Default for every brand group is
 * collapsed-to-first-10; presence in this set means "user clicked
 * Show all, render every row".
 */
export const SHOW_ALL_STORAGE_KEY = "planner-table-show-all-v1";

/** Cap before the per-brand row list is truncated and the "Show all" link appears. */
export const ROW_LIMIT_PER_BRAND = 10;

// ─── Key builders ───────────────────────────────────────────────────────────

export function phaseKey(phase: CreativePhase): string {
  return `phase:${phase}`;
}

export function brandKey(phase: CreativePhase, brandGroupKey: string): string {
  return `brand:${phase}:${brandGroupKey}`;
}

/**
 * A flat-mode DATE section's key in the SAME deviation set ("date:posted").
 * Date sections used to keep their toggles in component state only, so a
 * reload re-collapsed whatever the user had opened.
 */
export function dateSectionKey(sectionKey: string): string {
  return `date:${sectionKey}`;
}

// ─── Storage helpers ────────────────────────────────────────────────────────
//
// PER-VIEWER KEYS. Every key is suffixed with the signed-in viewer's scope
// (`lib/hooks/usePlannerStorageScope.ts`), so two accounts on one browser keep
// their own layout. The un-suffixed key is the LEGACY, browser-wide value:
// read once as a fallback when the viewer has no scoped value yet (migration,
// not reset), and never written again.
//
// `scope` is optional only so a pre-scope caller still reads the legacy key.

/** `${base}:${scope}`, or the legacy `base` when no scope is given. */
export function scopedStorageKey(base: string, scope?: string | null): string {
  return scope ? `${base}:${scope}` : base;
}

/**
 * A string[] stored as JSON, or null when absent / corrupt / blocked. Every
 * access is guarded: Safari private mode and blocked site data THROW on
 * `localStorage` itself, not just on `setItem`.
 */
export function readStoredStringArray(key: string): string[] | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.filter((v): v is string => typeof v === "string");
  } catch {
    return null;
  }
}

/** Scoped value first, then the legacy browser-wide value, then empty. */
function readScopedSet(base: string, scope?: string | null): Set<string> {
  const scoped = readStoredStringArray(scopedStorageKey(base, scope));
  if (scoped) return new Set(scoped);
  return new Set(scope ? readStoredStringArray(base) ?? [] : []);
}

export function writeStoredStringArray(
  key: string,
  values: Iterable<string>,
): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify([...values]));
  } catch {
    /* localStorage unavailable */
  }
}

export function readDeviationSet(scope?: string | null): Set<string> {
  return readScopedSet(DEVIATIONS_STORAGE_KEY, scope);
}

export function writeDeviationSet(
  deviations: ReadonlySet<string>,
  scope?: string | null,
): void {
  writeStoredStringArray(scopedStorageKey(DEVIATIONS_STORAGE_KEY, scope), deviations);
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

/** Read persisted "Show all" keys (scoped, legacy fallback). Empty on SSR. */
export function readShowAllSet(scope?: string | null): Set<string> {
  return readScopedSet(SHOW_ALL_STORAGE_KEY, scope);
}

/** Persist the "Show all" set. No-op on SSR / inaccessible storage. */
export function writeShowAllSet(
  set: ReadonlySet<string>,
  scope?: string | null,
): void {
  writeStoredStringArray(scopedStorageKey(SHOW_ALL_STORAGE_KEY, scope), set);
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

// ─── Viewer planner (VA / editor board) ─────────────────────────────────────

/**
 * `PlannerViewerBoard` opens EVERY phase and deal by default (Posted
 * included — that board never collapsed anything), so its set means
 * "collapsed" rather than "deviated", under its own key: sharing the creator
 * planner's deviation set would flip Posted for a user who sees both.
 * Same key builders (`phaseKey` / `brandKey`).
 */
export const VIEWER_COLLAPSED_STORAGE_KEY = "planner-viewer-collapsed-v1";

export function readViewerCollapsedSet(scope?: string | null): Set<string> {
  return new Set(
    readStoredStringArray(scopedStorageKey(VIEWER_COLLAPSED_STORAGE_KEY, scope)) ??
      [],
  );
}

export function writeViewerCollapsedSet(
  set: ReadonlySet<string>,
  scope?: string | null,
): void {
  writeStoredStringArray(
    scopedStorageKey(VIEWER_COLLAPSED_STORAGE_KEY, scope),
    set,
  );
}
