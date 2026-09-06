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
   * "there are none", because the CLIENT surfaces that share this row type
   * (RawClipsArea, use-awaiting-editor, FootageWorkflowActions) legitimately do
   * not ship the relation to the browser.
   *
   * ⚠️ THAT FAIL-OPEN IS SAFE ONLY WHERE A WRONG ANSWER IS COSMETIC, and the
   * 2026-09-05 review found three SERVER readers where it was not — the review
   * link showed a brand the creator's RAW clips to approve, the "ask" planner
   * offered a held row, and /admin/edit-jobs reported `heldReason: null` for a
   * row the worker refuses. All three now select the relation
   * (lib/review-link/*, lib/inspiration/ask-planner-rows.ts,
   * app/api/admin/edit-jobs/route.ts), and `ReviewLinkEligibilityInput` makes
   * it REQUIRED so a fourth caller cannot re-open it silently.
   *
   * `id` is present only for the sweep's dedupe key (see
   * {@link openPaidEditRequestId}); the hold itself reads `status` alone.
   */
  plannedEditRequests?: ReadonlyArray<{
    id?: string | null;
    status?: string | null;
  }> | null;
}

/** Reason 1 — the row is with the editor and nothing has come back. */
export function isOutAtEditor(row: { creativePhase?: string | null }): boolean {
  return row.creativePhase === EDITOR_HOLD_PHASE;
}

/**
 * The Prisma mirror of the INVERSE of {@link isOutAtEditor} — "this row is NOT
 * out at the assigned editor". Spread into any statement that must not act on
 * a row the publish worker is guaranteed to refuse for reason 1.
 *
 * ⛳ WHY IT EXISTS (publishing-06 / workers-crons-C1). `recoverOverdueScheduledPosts`
 * excluded exactly two edit-hold classes — `NOT_EDIT_GATED_WHERE` (which only
 * ever matches `autoEdit: true`) and `NO_OPEN_PAID_EDIT_REQUEST_WHERE` (reason
 * 3, the Ripple pool). Reason 1 — the ORDINARY state of the assigned-editor
 * rail — had no predicate there, so an overdue post sitting with an editor was
 * CAS-swapped and re-enqueued on EVERY 60-second tick, the worker refused it
 * every time, and each round trip wrote TWO creator-visible WARN PostLog rows:
 * ~2,880 lines a day, for the whole length of the editor's turnaround, one of
 * them ("Re-enqueued publish job … Publishing now.") false. The pool arm got
 * this fix on 2026-09-05; the assigned-editor arm did not. Both rails ship at
 * launch (owner, 2026-09-04).
 *
 * IT CANNOT STRAND, for the same reason the pool exclusion cannot: EDITING is
 * not terminal. The editor's FINISH is the single writer of FEEDBACK
 * (lib/editor/workflow.ts) and it leaves this phase, so the row re-enters the
 * sweep on the very next tick. `creativePhase` is non-nullable in the schema
 * (`CreativePhase @default(NOT_STARTED)`), so a plain `not` needs no null arm.
 *
 * ⚠️ REASON 2 IS DELIBERATELY NOT HERE, and cannot be. `hasUnacceptedEdit`
 * compares TWO COLUMNS (`videoId !== editedVideoId`), which no Prisma
 * `where` can express — it stays a code-side predicate only.
 */
export const NOT_OUT_AT_EDITOR_WHERE = Object.freeze({
  // `as const` keeps the literal type: an object-literal property would widen
  // "EDITING" to `string`, which Prisma's CreativePhase enum filter rejects.
  creativePhase: { not: EDITOR_HOLD_PHASE } as const,
}) satisfies Prisma.ScheduledPostWhereInput;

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
 * ── HOW LONG THIS HOLD CAN LAST. THE FIRST DRAFT SAID "~48h" AND WAS WRONG. ──
 * MEASURED (lib/editor/windows.ts:46,55,75): `EDIT_REQUEST_CLAIM_WINDOW_MS` 24h
 * + `EDIT_REQUEST_DELIVERY_WINDOW_MS` 24h + `EDIT_REQUEST_LATE_DECISION_GRACE_MS`
 * (defined AS the delivery window) 24h = **72h per claim cycle** with nobody
 * doing anything, at which point `sweepUnclaimedRequests` /
 * `sweepAbandonedClaims` cancel and refund and this hold releases.
 *
 * ⚠️ AND THE NUMBER OF CYCLES IS NOT BOUNDED. `releaseEditRequestByEditor`
 * (lib/editor/requests.ts:1817) hands a CLAIMED job back to the pool with a
 * FRESH `claimDeadlineAt` and deliberately does NOT spend `reclaimCount` (its
 * docblock at :1676 gives the reason, and the reason is good — an honest
 * hand-back must not burn the creator's automatic second chance). So an
 * unlucky job can be claimed and released repeatedly and this hold rides along.
 * Do NOT write "bounded, so it cannot strand" here again:
 *   • past `EDIT_GATE_SWEEP_WINDOW_MS` (7d) the sweep stops re-announcing, and
 *     past `MAX_OVERDUE_MS` (7d) `recoverOverdueScheduledPosts` stops
 *     re-enqueueing — which is that module's DOCUMENTED ruling for every
 *     overdue row, not something this hold invented;
 *   • past 7d the row stays SCHEDULED and the operator STRANDED alert names it
 *     (a pool row is NOT excluded from `ancientPublishableWhere` — that
 *     exclusion only matches autoEdit:true), so it surfaces for a human rather
 *     than vanishing.
 *   ⚠️ AND DO NOT WRITE THAT ACCEPTING THE CUT RESCUES IT. I checked, and it
 *     does not: `canEnqueue` needs an `effectiveScheduledAt`, which a
 *     videoId-only PATCH only gets through the `gainsVideo` fallback — and
 *     `gainsVideo` is `videoId != null && post.videoId == null`
 *     (app/api/posts/[id]/route.ts:2736), FALSE for a pool row, whose `videoId`
 *     already holds the raw clips. The creator action that DOES re-enqueue at
 *     any age is picking a NEW TIME, which sets `effectiveScheduledAt`
 *     directly — the same move the product's reschedule prompt already asks
 *     for, and the reason "publish late" is not the default anywhere here.
 * What the hold owes the creator instead of a bound is a message per JOB, which
 * is why the sweep's dedupe key carries {@link openPaidEditRequestId}.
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

/**
 * The `EditRequest` columns reason 3 needs.
 *
 * `status` is the hold itself. `id` is what makes the creator's message
 * per-JOB rather than per-post — see {@link openPaidEditRequestId}. Every
 * server reader of reason 3 projects through THIS constant; the 2026-09-05
 * review found it exported and referenced by nothing but its own guard while
 * the callers projected `EDIT_GATE_REQUEST_SELECT`, i.e. a select that pinned
 * nothing. It is spread alongside the gate select where a caller needs both.
 */
export const EDIT_HOLD_REQUEST_SELECT = Object.freeze({
  id: true,
  status: true,
}) satisfies Prisma.EditRequestSelect;

function isOpenPaidRequest(r: { status?: string | null }): boolean {
  return (
    typeof r.status === "string" &&
    (EDIT_REQUEST_OPEN_STATUSES as readonly string[]).includes(r.status)
  );
}

/** Reason 3 — a paid edit is out at the Ripple pool and nothing is back yet. */
export function hasOpenPaidEditRequest(row: EditorHoldRow): boolean {
  return (row.plannedEditRequests ?? []).some(isOpenPaidRequest);
}

/**
 * WHICH job is holding this row — the id of one open `EditRequest`, or null.
 *
 * ⚠️ THIS EXISTS BECAUSE A PER-POST DEDUPE KEY GOES SILENT ON THE SECOND HOLD.
 * `app/api/posts/[id]/route.ts` carries `spentAttempts` precisely so a creator
 * whose pool job was cancelled or timed out can send the SAME row again; on
 * that second send the post is held again, and with a `post-held-...:<postId>`
 * key `createNotification`'s permanent P2002 dedupe (lib/notification-service.ts)
 * and the outbox's `messageKey` both swallowed the message. The creator got
 * nothing but a WARN PostLog — the owner's rule ("a hold nobody is told about is
 * indistinguishable from the post disappearing") broken for every hold after
 * the first. The sibling `edit-request-returned-to-pool:${id}:${reclaimCount}`
 * learned the same lesson (lib/editor/notifications.ts).
 *
 * SORTED, so the answer is DETERMINISTIC when two jobs are open at once (a
 * supported shape: `EditRequest` has `@@index([scheduledPostId])` and no
 * unique). One message per (post, holding job) — bounded by the number of jobs
 * the creator actually paid for, which is the right bound.
 */
export function openPaidEditRequestId(row: EditorHoldRow): string | null {
  const ids = (row.plannedEditRequests ?? [])
    .filter(isOpenPaidRequest)
    .map((r) => r.id)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
  return ids.length === 0 ? null : ids.slice().sort()[0];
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
 *
 * ══ AND IT MUST BE TRUE IN EVERY *ROW* STATE REASON 3 CAN FIRE IN, AND ON
 *    EVERY EXIT. The first draft was false on both counts (2026-09-05 review):
 *
 *  1. IT SAID "the raw footage". Reason 3 is unconditional — it never consults
 *     the gate verdict — so it also fires on a row whose `videoId` IS an
 *     accepted, approved cut and which merely carries a SECOND live request.
 *     That row has no raw footage on it and the creator has already chosen a
 *     video. Both clauses were false. The copy below names no particular file.
 *
 *  2. IT SAID "It will publish once the finished video comes back and you
 *     choose it." That is one of TWO exits, and the other one is the exit the
 *     docblock above cites as the bound: `sweepUnclaimedRequests` /
 *     `sweepAbandonedClaims` CANCEL + refund, after which no video ever comes
 *     back, nothing is ever chosen, and the row publishes as it stands.
 *     A promise that is false on the timeout path is worse than no promise,
 *     because the timeout path is the likely one for an unclaimed job.
 *
 * So the copy states BOTH exits. It also avoids the word "cancel" entirely
 * ("if no editor finishes it"), which keeps rule 1 above intact while still
 * describing the refund the creator will actually see.
 */
export const EDITOR_HOLD_OPEN_REQUEST_REASON =
  "Held: a paid edit for this post is still with Ripple editors, so Ripple did not publish it at its scheduled time. When the cut comes back you choose whether to use it; if no editor finishes it, your credits come back and the post publishes as it stands.";

/** Notification title. A LITERAL, not `label.toLowerCase()` — that would print "ripple". */
export const EDITOR_HOLD_OPEN_REQUEST_TITLE =
  "Post on hold: waiting on Ripple editors";

/** Short label for a row chip / the email's subject line. */
export const EDITOR_HOLD_OPEN_REQUEST_LABEL = "Waiting on Ripple editors";

/**
 * Notification body + email body. NO "Held:" prefix — the sender adds none and
 * the worker adds its own.
 *
 * ⚠️ KEEP IT UNDER 200 CHARACTERS. `notifyCreatorPostHeldByOpenEditRequest`
 * runs it through `truncate(…, 200)`, and a sentence cut mid-word at the exact
 * moment a creator is asking "where did my post go" is its own small failure.
 * Pinned by lib/posts/__tests__/open-paid-edit-hold.test.ts.
 */
export const EDITOR_HOLD_OPEN_REQUEST_EXPLANATION =
  "This post is on hold: a paid edit is still with Ripple editors. When the cut arrives you choose whether to use it; if no editor finishes it, your credits come back and it publishes as it is.";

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
