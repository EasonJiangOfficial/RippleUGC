/**
 * "Do not publish this row yet" — the reasons a SCHEDULED post that has a video
 * and targets must still NOT publish because the editing round trip is unfinished.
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
 * ── Reason 1: OUT AT THE EDITOR (`creativePhase === "EDITING"`, PR #1351) ────
 *   - it is entered ONLY by HAND_OFF and REQUEST_REVISION (lib/footage/workflow.ts),
 *     i.e. exactly "the editor has it, nothing has come back";
 *   - the editor's FINISH moves it EDITING → FEEDBACK (lib/editor/workflow.ts) —
 *     that is the single writer of FEEDBACK — so a delivered row leaves reason 1.
 *
 * ── Reason 2: DELIVERED BUT NOT ACCEPTED (this file's second half) ───────────
 * Reason 1 alone left the SAME bug one step later. The editor's FINISH writes
 * the cut to `editedVideoId` and flips the phase to FEEDBACK; `videoId` is STILL
 * the raw footage. The hold released and the row published the RAW clips while
 * the finished cut sat unused. That is worse than the bug #1351 fixed, because
 * by then the creator believes the job is done.
 *
 * ACCEPTED means `videoId === editedVideoId`, and nothing else. That is the
 * creator pressing "Use this video" (components/posts/EditorDeliveryCard.tsx),
 * a plain `PATCH /api/posts/[id] { videoId }`. It is unambiguous because it
 * compares the exact column the publish path posts against the exact column the
 * editor's delivery writes — there is no third state and no clock involved.
 *
 * `footageApprovedAt` is deliberately NOT the signal. APPROVE (lib/footage/workflow.ts)
 * stamps it without touching `videoId`, so treating it as acceptance would
 * re-open the defect in its purest form: the creator says "the edit looks good"
 * and Ripple publishes the raw clips anyway.
 *
 * ── WAYS OUT (every way in has one; a hold with no exit is worse than the bug) ─
 *   1. "Use this video"        → videoId := editedVideoId          → publishes.
 *   2. "Keep my original"      → editedVideoId := null (PATCH)     → publishes the raw cut.
 *   3. REQUEST_REVISION        → back to reason 1, then the editor delivers again.
 *   4. The delivered Video is deleted → FK `onDelete: SetNull` clears editedVideoId.
 * A post that never involved an editor has a null `editedVideoId` and a phase
 * that was never EDITING, so it is untouched by both reasons.
 *
 * A held row is left SCHEDULED (never FAILED): the overdue-SCHEDULED recovery
 * cron re-enqueues it, so it publishes by itself once the hold clears. NOT
 * PENDING_APPROVAL — that status needs a SECOND actor (brand /approve, or the
 * creator's /self-approve) to clear it, and `creatorRequireApproval` is read
 * only for campaign-less posts, so it cannot even cover a brand-sponsored row.
 * Flipping status here would strand exactly the posts this hold protects.
 */
export const EDITOR_HOLD_PHASE = "EDITING";

export interface EditorHoldRow {
  creativePhase?: string | null;
  videoId?: string | null;
  editedVideoId?: string | null;
}

/** Reason 1 — the row is with the editor and nothing has come back. */
export function isOutAtEditor(row: { creativePhase?: string | null }): boolean {
  return row.creativePhase === EDITOR_HOLD_PHASE;
}

/**
 * Reason 2 — the editor delivered a cut and it is NOT what this post would
 * publish. Null `editedVideoId` (no editor, or the delivery was dismissed)
 * is never held.
 */
export function hasUnacceptedEdit(row: EditorHoldRow): boolean {
  return Boolean(row.editedVideoId) && row.videoId !== row.editedVideoId;
}

/**
 * The single publish-path predicate: a creator-facing sentence when the row
 * must be held, otherwise `null`. Callers log the sentence to PostLog so a
 * missed slot is never silent.
 */
export function editorHoldReason(row: EditorHoldRow): string | null {
  if (isOutAtEditor(row)) {
    return "Held: this post is with your editor, so Ripple did not publish the raw clips. It will publish once the edited video is back.";
  }
  if (hasUnacceptedEdit(row)) {
    return "Held: your editor sent a finished video back and it has not been chosen yet, so Ripple did not publish your raw clips. Open the post and press \"Use this video\", or \"Keep my original\" to publish the clips you filmed.";
  }
  return null;
}

/**
 * ── THE PRECONDITION REASON 1 ALWAYS ASSUMED, NOW ENFORCED ─────────────────
 *
 * Reason 1 above says EDITING "is entered ONLY by HAND_OFF and
 * REQUEST_REVISION". That was never true: `EDITING` is ALSO an ordinary
 * planner phase (lib/planner/creative-phase.ts), and `PATCH /api/posts/[id]`
 * accepted a phase-only change into it. So a creator who dragged a post they
 * were cutting THEMSELVES into the Editing column got, silently:
 *
 *   - `/editing` listing it as "Sent to your editor", with a "Pull it back"
 *     button for a hand-off that never happened;
 *   - the org's editor seeing it in their queue (lib/editor/videos.ts keys on
 *     this same column) and a "Video ready for editing" notification;
 *   - and worst, `editorHoldReason` holding it from publishing FOREVER — the
 *     worker returns without publishing, the row stays SCHEDULED, the
 *     overdue-SCHEDULED cron re-enqueues it, and it hits the same hold again.
 *
 * The fix is to make the sentence true rather than to weaken the predicate:
 * a plain phase change may not ENTER the hold. Every genuine hand-off still
 * goes through `footageAction`, so nothing about the protection #1351 added
 * changes. Re-asserting EDITING on a row that is ALREADY there is allowed —
 * that is what a planner reorder inside the Editing group sends.
 */
export const EDITOR_PHASE_IS_NOT_SELF_SERVE =
  "Send your clips to your editor to move a post into Editing. Ripple sets that phase itself when the hand-off happens.";

export function entersEditorHoldWithoutHandOff(
  nextPhase: string | null | undefined,
  currentPhase: string | null | undefined,
): boolean {
  return nextPhase === EDITOR_HOLD_PHASE && currentPhase !== EDITOR_HOLD_PHASE;
}
