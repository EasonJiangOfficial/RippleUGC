/**
 * Collapse-state persistence for the Notion-style post planner.
 *
 * Each row in the two-level structure has a unique key:
 *   - Status row:  "status:SCHEDULED"
 *   - Brand row:   "brand:SCHEDULED:<brandGroupKey>"
 *
 * STORAGE MODEL: a single Set<string> of keys that have "deviated from
 * default". Defaults are:
 *   - Active statuses (PUBLISHING / SCHEDULED / PENDING_APPROVAL) → expanded
 *   - Terminal statuses (PUBLISHED / FAILED / CANCELLED / REJECTED /
 *     PARTIALLY_PUBLISHED) → collapsed
 *   - Brand groups → expanded
 *
 * If a key is in the set, the row is rendered with the opposite of its
 * default. This means a fresh user with no localStorage sees the right
 * defaults, AND the set stays small for typical usage.
 */

import { ACTIVE_STATUSES, PostStatus } from "./grouping";

const STORAGE_KEY = "planner-table-deviations-v1";

// ─── Key builders ───────────────────────────────────────────────────────────

export function statusKey(status: PostStatus): string {
  return `status:${status}`;
}

export function brandKey(status: PostStatus, brandGroupKey: string): string {
  return `brand:${status}:${brandGroupKey}`;
}

// ─── Storage helpers ────────────────────────────────────────────────────────

/**
 * Read deviation keys from localStorage. Returns an empty Set on any error
 * (SSR, quota, JSON corruption) — collapse state is never load-bearing.
 */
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

/**
 * Write the deviation set to localStorage.
 *
 * Swallows quota / availability errors — collapse state is a nice-to-have,
 * not a correctness requirement.
 */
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

/** Whether a status group defaults to expanded (true) or collapsed (false). */
export function statusDefaultExpanded(status: PostStatus): boolean {
  return ACTIVE_STATUSES.has(status);
}

/** Brand groups always default to expanded. */
export function brandDefaultExpanded(): boolean {
  return true;
}

// ─── Resolution helpers ─────────────────────────────────────────────────────

/**
 * Whether a status row should currently render as expanded.
 *
 * - Default expanded, key in set → collapsed
 * - Default expanded, key NOT in set → expanded
 * - Default collapsed, key in set → expanded
 * - Default collapsed, key NOT in set → collapsed
 */
export function isStatusExpanded(
  status: PostStatus,
  deviations: ReadonlySet<string>,
): boolean {
  const def = statusDefaultExpanded(status);
  const deviated = deviations.has(statusKey(status));
  return deviated ? !def : def;
}

/**
 * Whether a brand row inside a status should render as expanded.
 * Brands default to expanded; a deviation means user collapsed it.
 */
export function isBrandExpanded(
  status: PostStatus,
  groupKey: string,
  deviations: ReadonlySet<string>,
): boolean {
  const def = brandDefaultExpanded();
  const deviated = deviations.has(brandKey(status, groupKey));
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

export function toggleStatusKey(
  status: PostStatus,
  current: ReadonlySet<string>,
): Set<string> {
  return toggleKey(current, statusKey(status));
}

export function toggleBrandKey(
  status: PostStatus,
  groupKey: string,
  current: ReadonlySet<string>,
): Set<string> {
  return toggleKey(current, brandKey(status, groupKey));
}
