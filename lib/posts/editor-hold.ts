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
// Type-only (erased at build), exactly as lib/posts/edit-gates.ts does — this
// module must stay importable from components/posts/RawClipsArea.tsx and
// lib/editor/use-awaiting-editor.ts as well as from the Railway worker.
import type { Prisma } from "@prisma/client";

export const EDITOR_HOLD_PHASE = "EDITING";

export interface EditorHoldRow {
  creativePhase?: string | null;
  videoId?: string | null;
  editedVideoId?: string | null;
  /**
   * The row's linked `EditRequest`s, projected through
   * {@link EDIT_HOLD_REQUEST_SELECT}. ABSENT is deliberately the same answer as
   * "there are none": every caller that does not select the relation keeps
   * exactly today's behaviour, and the ONE caller where a wrong answer publishes
   * raw clips (worker/index.ts) both selects it AND re-asserts it inside the
   * publish claim's own WHERE, so this failing open can never publish anything.
   */
  plannedEditRequests?: ReadonlyArray<{ status?: string | null }> | null;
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
 * ── Reason 3: A PAID EDIT IS OUT AND NOTHING IS BACK YET (editing-assignment-14)
 *
 * Reasons 1 and 2 cover the NAMED-editor rail end to end because that rail
 * MOVES THE POST: HAND_OFF flips `creativePhase` to EDITING (reason 1) and the
 * delivery writes `editedVideoId` (reason 2). The RIPPLE POOL rail deliberately
 * moves nothing — `PATCH /api/posts/[id]` with `handOffEditorUserId: "ripple:pool"`
 * creates the EditRequest, charges 4 EDIT credits and returns with
 * `creativePhase: post.creativePhase` (app/api/posts/[id]/route.ts:1914-1923;
 * the docblock at :1810-1824 says why it returns early). So between SUBMIT and
 * DELIVERY the post carries NO column saying "spoken for", both existing
 * reasons are inert, and the worker published the creator's RAW clips while a
 * pool editor was cutting the job they had already paid for.
 *
 * THE WINDOW THIS CLOSES IS EXACTLY AVAILABLE..CLAIMED, and it hands over with
 * no gap: `attachDeliveredCutInTx` writes `editedVideoId` INSIDE the same
 * transaction that flips the status to DELIVERED (lib/editor/requests.ts:1447),
 * so the instant reason 3 stops, reason 2 starts.
 *
 * ⚠️ IT IS NOT `EditRequest.autoEdit`. That flag means "this request must carry
 * material" — `createEditRequest` returns 400 AUTO_EDIT_WITHOUT_MATERIAL when it
 * is true with no assets (lib/editor/requests.ts:744) — and the pool arm sends
 * no assets, so the flag CANNOT be set at that door. The fact that matters here
 * is the one the relation already states: a live job is linked to this row.
 *
 * ⚠️ WHY NOT WIDEN `LIVE_AUTO_EDIT_REQUEST` (lib/posts/edit-gates.ts:235). That
 * frozen object does TWO jobs and only one wants widening: it also spreads into
 * `recoverOverdueScheduledPosts` as `NOT_EDIT_GATED_WHERE`
 * (lib/posts/recover-scheduled.ts:415), and DELIVERED is forever (nothing but
 * `requestEditRevision` ever leaves it). Widening would take every pool post out
 * of the overdue sweep PERMANENTLY — the exact opposite of the promise 40 lines
 * above this block. A hold that belongs in this file is written in this file.
 *
 * BOUNDED, SO IT CANNOT STRAND: an open request leaves AVAILABLE/CLAIMED within
 * ~48h with nobody doing anything — `sweepUnclaimedRequests` cancels at
 * `claimDeadlineAt`, `sweepAbandonedClaims` at `deliveryDeadlineAt` + grace
 * (lib/editor/request-sweep.ts). Both are status-only and rail-agnostic, and
 * cancelling refunds the 4 credits, which releases this hold.
 */
export const EDIT_REQUEST_OPEN_STATUSES = Object.freeze([
  "AVAILABLE",
  "CLAIMED",
] as const);

/**
 * The Prisma mirror of {@link hasOpenPaidEditRequest} and its exact inverse,
 * built from ONE frozen inner object so they cannot drift. Spread the `NO_` form
 * into any statement that must not act on a row whose paid edit is out.
 */
const OPEN_PAID_EDIT_REQUEST = Object.freeze({
  status: { in: [...EDIT_REQUEST_OPEN_STATUSES] },
}) satisfies Prisma.EditRequestWhereInput;

export const OPEN_PAID_EDIT_REQUEST_WHERE = Object.freeze({
  plannedEditRequests: { some: OPEN_PAID_EDIT_REQUEST },
}) satisfies Prisma.ScheduledPostWhereInput;

export const NO_OPEN_PAID_EDIT_REQUEST_WHERE = Object.freeze({
  plannedEditRequests: { none: OPEN_PAID_EDIT_REQUEST },
}) satisfies Prisma.ScheduledPostWhereInput;

/** The `EditRequest` columns reason 3 reads. */
export const EDIT_HOLD_REQUEST_SELECT = Object.freeze({
  status: true,
}) satisfies Prisma.EditRequestSelect;

/** Reason 3 — a paid edit is out at the Ripple pool and nothing is back yet. */
export function hasOpenPaidEditRequest(row: EditorHoldRow): boolean {
  return (row.plannedEditRequests ?? []).some(
    (r) =>
      typeof r.status === "string" &&
      (EDIT_REQUEST_OPEN_STATUSES as readonly string[]).includes(r.status),
  );
}

/**
 * ── REASON 3'S COPY, IN ONE PLACE ──────────────────────────────────────────
 *
 * Four strings, and no surface may re-word them: the worker logs the sentence
 * verbatim to PostLog, the sweep hands the label and the explanation to the
 * in-app notification and to the email, and a creator reading two different
 * phrasings of one hold concludes the system is confused.
 *
 * ⚠️ THE COPY DELIBERATELY DOES NOT SAY "CANCEL THE EDIT".
 * `cancelEditRequestByCreator` is AVAILABLE-only, so telling a creator whose job
 * is already CLAIMED to cancel points them at a button that is not there. Every
 * word below is true in BOTH open states.
 */
export const EDITOR_HOLD_OPEN_REQUEST_REASON =
  "Held: your clips are with Ripple editors, so Ripple did not publish the raw footage. It will publish once the finished video comes back and you choose it.";

/** Notification title. A LITERAL, not `label.toLowerCase()` — that would print "ripple". */
export const EDITOR_HOLD_OPEN_REQUEST_TITLE =
  "Post on hold: waiting on Ripple editors";

/** Short label for a row chip / the email's subject line. */
export const EDITOR_HOLD_OPEN_REQUEST_LABEL = "Waiting on Ripple editors";

/**
 * Notification body + email body. NO "Held:" prefix — the sender adds none and
 * the worker adds its own.
 */
export const EDITOR_HOLD_OPEN_REQUEST_EXPLANATION =
  "This post is on hold because the edit you paid for hasn't come back yet. It won't publish until the finished video is here and you choose it.";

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
  // Reason 3 is LAST: reasons 1 and 2 are LATER phases of the same round trip
  // and their sentences are more specific, so whichever of them applies wins.
  if (hasOpenPaidEditRequest(row)) return EDITOR_HOLD_OPEN_REQUEST_REASON;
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
