/**
 * Persistence for placeholder-row dismissals in the post planner.
 *
 * Each "Click to fill slot" row in the planner is a synthetic placeholder
 * keyed by today's local date (see lib/planner/placeholder-rows.ts). When
 * the user dismisses a placeholder via the hover-X, the dismissal must
 * survive:
 *   - polling refreshes (already covered by the in-memory Set in
 *     PostPlannerTable),
 *   - full page reloads,
 *   - any parent remount that resets component state.
 *
 * Storage key is scoped by today's local date so dismissals auto-expire
 * at midnight — once `today` rolls over, the placeholder generator
 * emits fresh ids and the previous date's stored entries are simply
 * unreferenced (and replaced the next time the user dismisses one).
 *
 * Storage key shape: `planner:dismissed-placeholders:YYYY-MM-DD`.
 */

const STORAGE_KEY_PREFIX = "planner:dismissed-placeholders:";

function storageKey(date: string): string {
  return `${STORAGE_KEY_PREFIX}${date}`;
}

/**
 * Read the persisted set of dismissed-placeholder ids for `date`.
 *
 * Returns an empty set on SSR, malformed JSON, non-array payloads, or any
 * other storage failure mode — the planner can always re-derive the set
 * by inspecting current state, so silent fallback is preferable to a
 * thrown error.
 */
export function readDismissedPlaceholders(date: string): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(storageKey(date));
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
 * Persist the full dismissed-placeholder set for `date`. No-op on SSR or
 * when localStorage is unavailable (private mode, quota exceeded).
 */
export function writeDismissedPlaceholders(
  date: string,
  ids: ReadonlySet<string>,
): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey(date), JSON.stringify([...ids]));
  } catch {
    /* localStorage unavailable */
  }
}
