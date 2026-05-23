/**
 * View-state persistence for the Notion-style post planner.
 *
 * The planner exposes two view tabs above its search bar:
 *
 *   ┌──────────┬──────┐
 *   │  Active  │  All │   ← shown above the search input
 *   └──────────┴──────┘
 *
 * • Active (default) — hides terminal-status posts (PUBLISHED,
 *   PARTIALLY_PUBLISHED, FAILED, REJECTED, CANCELLED). Status headers for
 *   those buckets are not rendered at all.
 * • All — every post is shown. Terminal headers are visible (collapsed by
 *   default per collapse-state.ts).
 *
 * Selection persists in localStorage so the user's preference survives
 * reloads. We validate on read and fall back to "active" for any
 * unknown / corrupted value — view state is preference, never load-bearing.
 *
 * The module mirrors the structure of collapse-state.ts (SSR-safe,
 * swallows quota errors, version-suffixed storage key) so the same testing
 * patterns apply.
 */

import {
  coerceStatus,
  PostStatus,
  PlannerPost,
  STATUS_ORDER,
} from "./grouping";

// ─── Public API types ───────────────────────────────────────────────────────

/** The two views the user can toggle between. */
export type PlannerView = "active" | "all";

/** Default view shown to a fresh user (no localStorage entry). */
export const DEFAULT_VIEW: PlannerView = "active";

/**
 * Statuses considered terminal for the purpose of view filtering.
 *
 * NOTE: This is intentionally tighter than `!ACTIVE_STATUSES`. ACTIVE_STATUSES
 * in grouping.ts is used for the "default expanded?" decision, and is a
 * positive set. Here we list the terminal set explicitly so anyone adding a
 * NEW intermediate status to the Prisma enum (e.g. "QUEUED") will appear in
 * the Active view by default rather than being silently hidden.
 *
 * Keep in sync with prisma/schema.prisma `PostStatus` enum.
 */
export const TERMINAL_STATUSES: ReadonlySet<PostStatus> = new Set<PostStatus>([
  "PUBLISHED",
  "PARTIALLY_PUBLISHED",
  "FAILED",
  "REJECTED",
  "CANCELLED",
]);

// ─── Storage ────────────────────────────────────────────────────────────────

const STORAGE_KEY = "planner-view-v1";

/**
 * Validate a raw localStorage value into a `PlannerView`. Returns
 * `DEFAULT_VIEW` for anything we don't recognize so a corrupted /
 * tampered / future-versioned value never breaks the planner.
 */
export function coerceView(raw: unknown): PlannerView {
  if (raw === "active" || raw === "all") return raw;
  return DEFAULT_VIEW;
}

/**
 * Read the persisted view from localStorage.
 *
 * Returns `DEFAULT_VIEW` on:
 *   - SSR / no `window`
 *   - missing key
 *   - any storage / parse error
 *   - unknown value (defensive — protects against future schema changes)
 */
export function readView(): PlannerView {
  if (typeof window === "undefined") return DEFAULT_VIEW;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw == null) return DEFAULT_VIEW;
    return coerceView(raw);
  } catch {
    return DEFAULT_VIEW;
  }
}

/**
 * Persist the view selection. Swallows quota / availability errors —
 * view state is a preference, not a correctness requirement.
 */
export function writeView(view: PlannerView): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, view);
  } catch {
    /* localStorage unavailable */
  }
}

// ─── Filtering helper ───────────────────────────────────────────────────────

/**
 * Should a post with this status be shown under the given view?
 *
 * - "all"    → every status is visible.
 * - "active" → only NON-terminal statuses.
 *
 * Returns a boolean so callers can use it directly with `Array.prototype.filter`.
 */
export function postVisibleInView(
  status: PostStatus,
  view: PlannerView,
): boolean {
  if (view === "all") return true;
  return !TERMINAL_STATUSES.has(status);
}


/**
 * Filter posts by view. Single source of truth used both by PostPlannerTable's
 * `visiblePosts` useMemo and by the test suite — so a test failure flags any
 * regression in the actual production filter, not a parallel re-implementation.
 *
 * Pure / synchronous so it stays trivially testable.
 */
export function visiblePostsForView(
  posts: ReadonlyArray<PlannerPost>,
  view: PlannerView,
): PlannerPost[] {
  if (view === "all") return [...posts];
  return posts.filter((p) => postVisibleInView(coerceStatus(p.status), view));
}

/**
 * The ordered list of status sections that the given view should ALWAYS
 * render — even when zero posts match. The planner renders one section per
 * entry so the user has a per-status "Add a post" affordance even in the
 * empty state.
 *
 * - "active" → non-terminal statuses, in STATUS_ORDER order.
 * - "all"    → every status, in STATUS_ORDER order.
 *
 * Pure helper so the same list drives both production rendering and tests.
 */
export function statusesForView(view: PlannerView): PostStatus[] {
  if (view === "all") return [...STATUS_ORDER];
  return STATUS_ORDER.filter((s) => !TERMINAL_STATUSES.has(s));
}
