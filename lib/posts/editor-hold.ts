/**
 * "This row is out at an editor" — the ONE reason a SCHEDULED post that has a
 * video and targets must still NOT publish.
 *
 * WHY (regression from PR #1349): the auto-editing hand-off puts the creator's
 * RAW clips in `ScheduledPost.videoId` (that IS the design — the editor's cut
 * comes back on `editedVideoId`, see app/api/editor/videos/[id]/route.ts) and
 * only moves `creativePhase` FILMING/NOT_STARTED → EDITING. Status stays
 * SCHEDULED. The publish gate is status + a non-null videoId + >=1 target, and
 * nothing on the publish path read `creativePhase` — so raw, unedited footage
 * published to the creator's real accounts at the scheduled time whether or not
 * the editor ever delivered.
 *
 * WHY `creativePhase === "EDITING"` IS THE RIGHT GATE (verified, not assumed):
 *   - it is entered ONLY by HAND_OFF and REQUEST_REVISION (lib/footage/workflow.ts),
 *     i.e. exactly "the editor has it, nothing has come back";
 *   - the editor's FINISH moves it EDITING → FEEDBACK (lib/editor/workflow.ts) —
 *     that is the single writer of FEEDBACK — so a delivered row is no longer held;
 *   - the creator's "Use this video" (components/posts/EditorDeliveryCard.tsx) is a
 *     plain `PATCH { videoId }` and APPROVE only stamps `footageApprovedAt`;
 *     NEITHER touches creativePhase, so an accepted edit sits in FEEDBACK and
 *     publishes normally. Gating on EDITING therefore cannot strand it.
 *
 * A held row is left SCHEDULED (never FAILED): the overdue-SCHEDULED recovery
 * cron re-enqueues it, so it publishes by itself once the edit comes back.
 */
export const EDITOR_HOLD_PHASE = "EDITING";

export function isOutAtEditor(row: {
  creativePhase?: string | null;
}): boolean {
  return row.creativePhase === EDITOR_HOLD_PHASE;
}
