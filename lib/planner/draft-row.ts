/**
 * Pure helpers for the planner's Notion-style "+ Add" → optimistic draft
 * row flow. Extracted from PostPlannerTable so the wiring is unit-testable
 * without rendering React or hitting the network.
 *
 * Flow the helpers support (orchestrated by PostPlannerTable):
 *   1. User clicks "+ Add" in a section (or "+ New page" in a brand group).
 *   2. Frontend calls `buildOptimisticDraft(...)` to mint a placeholder
 *      ApiPost-shaped row with a temp id (`temp:<uuid>`). The row is
 *      inserted into `posts` state immediately so the table reflects it.
 *   3. Frontend POSTs /api/posts/draft. On 201, calls
 *      `reconcileOptimisticDraft(posts, tempId, realPost)` to swap the
 *      placeholder for the server's canonical row.
 *   4. On error, calls `rollbackOptimisticDraft(posts, tempId)` to remove
 *      the placeholder.
 *
 * Keeping these as pure functions mirrors the existing pattern in
 * lib/planner/grouping.ts + lib/planner/status-picker.ts — production
 * code and tests call the SAME helpers.
 */

import type { PlannerPost } from "./grouping";

/** Anything matching the PostPlannerTable's local `ApiPost` shape. */
export interface OptimisticPost extends PlannerPost {
  // Optional reference-video fields (forwarded through unchanged — the
  // helpers don't touch them on draft creation).
  referenceVideoType?: "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO" | null;
  referenceVideoId?: string | null;
  referenceVideoSnapshot?: unknown;
}

/** Args for building a placeholder row before the server responds. */
export interface OptimisticDraftArgs {
  /** Temporary id used to identify this placeholder during reconcile. */
  readonly tempId: string;
  /** Campaign the user clicked "+ Add" in (empty string = unbound). */
  readonly campaignId: string;
  /**
   * ISO 8601 timestamp the row should display. Should match what the
   * server will use so the row doesn't visibly jump on reconcile.
   */
  readonly scheduledAtIso: string;
  /**
   * Initial planner section to drop the row into. Defaults to NOT_STARTED
   * to match the server-side default in POST /api/posts/draft. Passing a
   * specific phase here lets clicks from "+ Add" inside a non-default
   * section (Filming, Editing, Feedback) land the optimistic row in the
   * right place without flickering through NOT_STARTED first.
   */
  readonly creativePhase?:
    | "NOT_STARTED"
    | "FILMING"
    | "EDITING"
    | "FEEDBACK"
    | "ERROR"
    | "POSTED";
}

/**
 * Mint a placeholder row that looks just like a freshly-created draft so
 * the planner table can render it without flicker. Fields not relevant to
 * the table (script, hashtags, etc.) are intentionally omitted — the
 * slideout fetches the canonical row via GET /api/posts/[id] when opened.
 */
export function buildOptimisticDraft(args: OptimisticDraftArgs): OptimisticPost {
  return {
    id: args.tempId,
    status: "SCHEDULED",
    // creativePhase: the optimistic row lands in the caller's chosen
    // section so "+ Add" inside Filming/Editing/Feedback doesn't visibly
    // bounce through NOT_STARTED. Server matches via the same field in
    // the POST /api/posts/draft body.
    creativePhase: args.creativePhase ?? "NOT_STARTED",
    description: "", // displays as "(untitled)" via firstLine() in PostPlannerTable
    scheduledAt: args.scheduledAtIso,
    campaignId: args.campaignId || null,
    video: null,
    targets: [],
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
  };
}

/**
 * Generate a temp id. We use `temp:` prefix so any code path can quickly
 * test `isOptimisticDraft(id)` without a shape inspection. Random suffix
 * is sufficient — collisions across simultaneous clicks would be
 * astronomical and harmless (each click reconciles independently).
 */
export function makeTempDraftId(): string {
  // Math.random — not crypto — because the only requirement is uniqueness
  // inside one tab session. The id is replaced by the server's cuid on
  // reconcile, so no security boundary depends on this value.
  const rand = Math.random().toString(36).slice(2, 12);
  return `temp:${Date.now().toString(36)}:${rand}`;
}

/** True if `id` came from `makeTempDraftId`. */
export function isOptimisticDraft(id: string): boolean {
  return id.startsWith("temp:");
}

/**
 * Replace the optimistic placeholder in `posts` with the canonical row
 * returned by POST /api/posts/draft. Preserves array order so the user
 * doesn't see the row jump. Returns a NEW array (immutable update).
 *
 * If `tempId` isn't found, returns the input unchanged — a no-op is
 * safer than appending duplicate rows when the user's flow ran into
 * a polling refresh that already swept the row in.
 */
export function reconcileOptimisticDraft<T extends OptimisticPost>(
  posts: ReadonlyArray<T>,
  tempId: string,
  realPost: T,
): T[] {
  const idx = posts.findIndex((p) => p.id === tempId);
  if (idx === -1) {
    // Already reconciled by a poll or another mutation — avoid the
    // double-insert footgun. Still ensure the real row is present.
    if (posts.some((p) => p.id === realPost.id)) {
      return posts.slice();
    }
    return [...posts, realPost];
  }
  // A poll that landed after the server committed the draft (but before this
  // response) already holds the real row. Swapping the temp row in as well
  // would list it twice: drop the temp row, refresh the real one in place.
  if (posts.some((p) => p.id === realPost.id)) {
    return posts
      .filter((p) => p.id !== tempId)
      .map((p) => (p.id === realPost.id ? realPost : p));
  }
  const next = posts.slice();
  next[idx] = realPost;
  return next;
}

/**
 * Remove the optimistic placeholder. Called on error to roll back. Returns
 * a NEW array (immutable update). No-op if the placeholder is already gone.
 */
export function rollbackOptimisticDraft<T extends OptimisticPost>(
  posts: ReadonlyArray<T>,
  tempId: string,
): T[] {
  const idx = posts.findIndex((p) => p.id === tempId);
  if (idx === -1) return posts.slice();
  const next = posts.slice();
  next.splice(idx, 1);
  return next;
}
