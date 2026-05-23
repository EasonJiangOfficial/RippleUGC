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
}

/** Minimal shape of a post the reducer needs to touch. */
export interface ReferenceVideoPostLike {
  readonly id: string;
  readonly referenceVideoType?: ReferenceVideoType | null;
  readonly referenceVideoId?: string | null;
  readonly referenceVideoSnapshot?: unknown;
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
    };
  });
  return hit ? next : posts;
}
