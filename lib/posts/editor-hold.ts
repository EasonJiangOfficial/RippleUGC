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

/**
 * ── WHEN IS "SEND CLIPS TO YOUR EDITOR" WORTH OFFERING AT ALL? ─────────────
 *
 * Owner, 2026-08-23, verbatim: *"on teh post page why is there a send post to
 * editor, if this post is already posted"*. A PUBLISHED post still rendered
 * the editor picker and the "Send clips to {Name}" button, because the only
 * gate this control had was the CREATIVE PHASE — and a published row whose
 * phase is still FILMING/NOT_STARTED (the common case: nobody ever moved it)
 * sailed straight through it.
 *
 * The rule is NOT "hide it on PUBLISHED". It is the lifecycle question the
 * hand-off actually asks: **can what this post publishes still change?**
 * Handing clips to an editor is a promise that the cut coming back will be
 * the thing that goes out. Where that promise cannot be kept, the offer is a
 * lie, not a refusal, so it is not rendered at all.
 *
 * Derived from `lib/posts/status-transitions.ts`, which already owns the
 * lifecycle — this is that matrix read as "is a future publish still
 * reachable for this row?", not a second opinion about it:
 *
 *   SCHEDULED         OFFER  — nothing is out yet; the slot is still ahead.
 *   PENDING_APPROVAL  OFFER  — held for a brand decision, nothing published.
 *                              A better cut is exactly what helps it pass.
 *   FAILED            OFFER  — `FAILED → SCHEDULED` is a USER transition
 *                              (retry). Nothing went live, and re-cutting
 *                              before the retry is the sensible repair.
 *   REJECTED          OFFER  — the one exit is `resubmitForReview`, which
 *                              REFUSES unless the video actually changed
 *                              (lib/review-link/resubmit-gate). An editor is
 *                              the main way a creator changes it.
 *
 *   PUBLISHING        HIDE   — the worker owns the row and is uploading the
 *                              CURRENT file right now. A cut that comes back
 *                              in ten minutes cannot overtake it, and every
 *                              user transition out of PUBLISHING is blocked.
 *   PUBLISHED         HIDE   — terminal success. The video is live on the
 *                              creator's real accounts; no edit can reach it.
 *                              This is the reported bug.
 *   PARTIALLY_PUBLISHED HIDE — live on at least one platform. The remaining
 *                              targets are repaired by the retry-target API,
 *                              which re-posts THE SAME file; swapping in an
 *                              editor's cut mid-way would publish two
 *                              different videos under one post.
 *   CANCELLED         HIDE   — terminal with no exit at all. The editor's cut
 *                              would come back to a post that will never
 *                              publish it.
 *
 * An UNKNOWN or absent status means "there is no row yet" — the New video
 * composer and the /editing submit panel both mount the control before the
 * post exists — and MUST stay offerable. Failing open here is deliberate: the
 * cost of a wrong hide is the owner's 2026-08-18 bug (*"in the plan flow I
 * didnt see uploading clips"*), where a missing fact blanked the feature.
 */
export const SEND_CLIPS_STATUSES = [
  "SCHEDULED",
  "PENDING_APPROVAL",
  "FAILED",
  "REJECTED",
] as const;

/**
 * The CREATIVE-PHASE half, unchanged in meaning and moved here so it sits with
 * the status half instead of inside a component.
 *
 * `EDITOR_HOLD_PHASE` is this module's own constant, not a copy of one, and
 * callers import it from here rather than spelling "EDITING" out. It is
 * absent from this allowlist for the reason reason 1 at the top of the file
 * gives: a row in that phase is already AT the editor. FEEDBACK and DONE are out for
 * the mirror reason — the cut already came back. Only a post nobody has handed
 * off yet (or one with no phase recorded at all) can be handed off.
 */
const HAND_OFF_PHASES = ["FILMING", "NOT_STARTED"] as const;

export interface SendClipsRow {
  /** `ScheduledPost.status`. Absent means "no row yet" — see above. */
  readonly status?: string | null;
  readonly creativePhase?: string | null;
}

/**
 * THE single predicate for whether the hand-off control is offered anywhere.
 * Every surface (post page, planner slide-out, New video composer, /editing)
 * mounts `SendClipsToEditorButton`, and that component is this function's only
 * caller, so no surface can grow its own answer.
 */
export function canSendClipsToEditor(row: SendClipsRow): boolean {
  if (
    row.status &&
    !(SEND_CLIPS_STATUSES as readonly string[]).includes(row.status)
  ) {
    return false;
  }
  if (!row.creativePhase) return true;
  return (HAND_OFF_PHASES as readonly string[]).includes(row.creativePhase);
}
