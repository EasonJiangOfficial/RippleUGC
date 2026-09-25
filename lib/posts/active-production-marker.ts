/**
 * Pure "is this row actively being worked on" predicate.
 *
 * Extracted out of `lib/posts/recover-scheduled.ts` (task #129) so a CLIENT
 * component can reuse the core production markers used by recovery, without pulling
 * `recover-scheduled.ts`'s server-only dependencies (Prisma, BullMQ/ioredis,
 * the alerts registry) into a browser bundle. This file has zero server
 * imports on purpose — it is safe to import from a `"use client"` component.
 *
 * `recover-scheduled.ts` re-exports `hasActiveProductionMarker` from here so
 * existing importers keep working unchanged. Recovery and destructive cleanup
 * also check editing work on this post, which the planner does not project;
 * see that file's
 * `ACTIVE_PRODUCTION_MARKERS` docblock for the full "why" (in particular why
 * `creativePhase` is in this list and why `NOT_STARTED` is deliberately NOT a
 * marker).
 */

/** The subset of ScheduledPost fields the predicate reads. */
export interface ActiveProductionMarkerFields {
  campaignId: string | null;
  /** Accepts a serialized ISO string too — client payloads arrive as JSON. */
  ultraScriptDroppedAt: Date | string | null;
  script: string | null;
  referenceVideoId: string | null;
  creativePhase: string;
}

/**
 * True when a row carries ANY sign of active production: a live campaign, an
 * Ultra script-drop, a written script, a linked reference video, or a
 * creativePhase the creator has moved off the default `NOT_STARTED`.
 *
 * The planner uses these core fields for its targetless status. The recovery
 * sweep adds server-side editing evidence before classifying an empty shell.
 */
export function hasActiveProductionMarker(
  post: ActiveProductionMarkerFields,
): boolean {
  return (
    post.campaignId !== null ||
    post.ultraScriptDroppedAt !== null ||
    post.script !== null ||
    post.referenceVideoId !== null ||
    post.creativePhase !== "NOT_STARTED"
  );
}

/** Editor-specific evidence that a post must not be treated as disposable. */
export function hasEditingWorkMarker(post: {
  editorState: string;
  editedVideoId: string | null;
  editedByUserId: string | null;
  editStartedAt: Date | string | null;
  editClaimDueAt: Date | string | null;
  editDeliveryDueAt: Date | string | null;
  batchEditRequestId: string | null;
  editTask: { id: string } | null;
  _count: { editAssets: number; editDeliveries: number; revisionEvents: number; editBreaks: number; plannedEditRequests: number };
}): boolean {
  return post.editorState !== "NOT_STARTED" || post.editedVideoId !== null ||
    post.editedByUserId !== null || post.editStartedAt !== null ||
    post.editClaimDueAt !== null || post.editDeliveryDueAt !== null ||
    post.batchEditRequestId !== null ||
    post._count.editAssets > 0 || post._count.editDeliveries > 0 ||
    post._count.revisionEvents > 0 || post._count.editBreaks > 0 ||
    post._count.plannedEditRequests > 0 || post.editTask !== null;
}
