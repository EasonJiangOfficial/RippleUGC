/**
 * Pure reducer used by PostPlannerTable to apply an optimistic
 * reference-video link/unlink to the local posts array.
 *
 * Keeping the logic out of the component makes it unit-testable in node
 * env (no React) and ensures the prod path and the test path execute
 * the same code (matches the `applyOptimisticStatus` pattern that the
 * status picker uses).
 */
import type { ReferenceVideoSnapshot, ReferenceVideoType } from "./reference-video";

/**
 * The update produced by ReferenceVideoCell / InspirationPickerPanel /
 * ReferenceVideoViewer. Either an attach (all fields populated) or a
 * detach (all three fields null).
 */
export interface ReferenceVideoChange {
  readonly type: ReferenceVideoType | null;
  readonly referenceVideoId: string | null;
  readonly snapshot: ReferenceVideoSnapshot | null;
  /**
   * The post's script AFTER an attach — the server auto-fills it from the
   * reference's stored transcript when the script was empty. When present
   * (non-empty), the reducer mirrors it onto the row so the planner's Script
   * cell reflects the fill immediately instead of waiting for the next poll.
   * Absent/null on detaches and on attaches that didn't fill anything.
   */
  readonly script?: string | null;
  /**
   * The post's caption (`description`) AFTER an attach — the server auto-fills
   * it from the reference's caption (hashtags stripped) when the description
   * was empty. Mirrored onto the row like `script` so the planner's caption
   * reflects the fill immediately. Absent/null on detaches and no-fill attaches.
   */
  readonly description?: string | null;
}

/** Minimal shape of a post the reducer needs to touch. */
export interface ReferenceVideoPostLike {
  readonly id: string;
  readonly referenceVideoType?: ReferenceVideoType | null;
  readonly referenceVideoId?: string | null;
  readonly referenceVideoSnapshot?: unknown;
  readonly script?: string | null;
  readonly description?: string | null;
}

/**
 * Return a new posts array with the reference-video fields on the
 * matching post replaced. Pure — does not mutate the input list or any
 * post object inside it. Other rows pass through by reference.
 *
 * If the post id isn't found, the input list is returned unchanged
 * (`===` identity preserved) so React can skip the re-render.
 */
export function applyReferenceVideoChange<P extends ReferenceVideoPostLike>(
  posts: readonly P[],
  postId: string,
  change: ReferenceVideoChange,
): readonly P[] {
  let hit = false;
  const next = posts.map((p) => {
    if (p.id !== postId) return p;
    hit = true;
    return {
      ...p,
      referenceVideoType: change.type,
      referenceVideoId: change.referenceVideoId,
      referenceVideoSnapshot: change.snapshot,
      // Mirror the server's transcript auto-fill onto the row, but never
      // clobber a local script with null/"" (detaches and no-fill attaches
      // leave the script untouched).
      ...(change.script ? { script: change.script } : {}),
      // Same for the caption auto-fill (reference caption, hashtags stripped).
      ...(change.description ? { description: change.description } : {}),
    };
  });
  return hit ? next : posts;
}

/**
 * Merge a freshly-fetched posts array with locally pending reference-
 * video mutations. For rows that currently have a PENDING link/unlink
 * in flight, the LOCAL reference-video fields win — otherwise a stale
 * 15s poll response would clobber the optimistic write and bounce
 * the chip back to the pre-write state (codex-review-pass-2-2).
 *
 * Rows not in `pendingPostIds` are taken verbatim from `incoming`.
 * Other planner fields (status, scheduledAt, targets, …) are always
 * taken from the server — only the reference-video columns are
 * preserved from the local copy.
 */
export function mergeReferenceVideoWithPending<P extends ReferenceVideoPostLike>(
  incoming: ReadonlyArray<P>,
  local: ReadonlyArray<P>,
  pendingPostIds: ReadonlySet<string>,
): P[] {
  if (pendingPostIds.size === 0) return [...incoming];
  const localById = new Map<string, P>();
  for (const p of local) localById.set(p.id, p);
  return incoming.map((p) => {
    if (!pendingPostIds.has(p.id)) return p;
    const localRow = localById.get(p.id);
    if (!localRow) return p;
    return {
      ...p,
      referenceVideoType: localRow.referenceVideoType,
      referenceVideoId: localRow.referenceVideoId,
      referenceVideoSnapshot: localRow.referenceVideoSnapshot,
    };
  });
}

/**
 * What an open form field shows after a reference attach answers.
 *
 * The attach route auto-fills a caption or script ONLY when that field was
 * empty on the server (lib/posts/reference-video.ts linkReferenceVideo). So the
 * form adopts the server's value only when the field is empty in the form AND
 * empty in `lastKnown` (the last value known to be on the server, i.e. the
 * autosave baseline). A field that differs from `lastKnown` holds text the
 * creator typed and has not saved yet (a cleared caption included); it always
 * wins, and the creator's own autosave then PATCHes it over the fill.
 */
export function fieldAfterReferenceAttach(
  local: string,
  lastKnown: string | null | undefined,
  server: string | null | undefined,
): string {
  if (!server || local !== "" || (lastKnown ?? "") !== "") return local;
  return server;
}
