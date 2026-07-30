/**
 * Pure "is this row actively being worked on" predicate.
 *
 * Extracted out of `lib/posts/recover-scheduled.ts` (task #129) so a CLIENT
 * component can reuse the EXACT same rule the recovery sweep uses to tell a
 * genuinely mid-pipeline row from an abandoned/broken one, without pulling
 * `recover-scheduled.ts`'s server-only dependencies (Prisma, BullMQ/ioredis,
 * the alerts registry) into a browser bundle. This file has zero server
 * imports on purpose — it is safe to import from a `"use client"` component.
 *
 * `recover-scheduled.ts` re-exports `hasActiveProductionMarker` from here so
 * every existing importer (lib/drive/recover-targetless-shells.ts,
 * scripts/cleanup-abandoned-shells.ts) keeps working unchanged. There is
 * exactly ONE implementation of this rule; see that file's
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
 * This is the single source of truth for "is this videoless/targetless
 * SCHEDULED row legitimately mid-pipeline, or is it abandoned/broken" —
 * consumed by the recovery sweep's alert buckets AND (task #129) the
 * planner's own "can this row ever publish" display logic. Do not
 * re-implement this check anywhere else.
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
