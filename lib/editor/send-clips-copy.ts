/**
 * Creator-facing copy for sending clips to an assigned editor.
 *
 * Callers: SendClipsToEditorButton, CreatorEditorRoster, GET /api/creator/editors.
 * No schema change. Owner: planner + New video + slideout must name the editor
 * ("Send clips to {Name}" or "Upload clips to your editor").
 */
export const SEND_CLIPS_FALLBACK_LABEL = "Upload clips to your editor";

/** Same tooltip as the auto-edit / Lite lock. */
export const SEND_CLIPS_UPGRADE_TOOLTIP = "Upgrade to Pro or Max";

export function sendClipsToEditorLabel(
  editorName: string | null | undefined,
): string {
  const name = editorName?.trim();
  if (name) return `Send clips to ${name}`;
  return SEND_CLIPS_FALLBACK_LABEL;
}

/**
 * Why the hand-off control is not usable right now, in the creator's words.
 *
 * `null` means "no refusal — the control is live". Every other value is a
 * sentence the creator can ACT on.
 *
 * ⚠️ WHERE IT IS RENDERED CHANGED ON 2026-08-31, THE VALUES DID NOT. The
 * owner asked for the grey sentence under the send button to go, so
 * `SendClipsToEditorButton` now renders it VISUALLY HIDDEN (`sr-only`) and
 * points the button at it with `aria-describedby`, plus `title` for the
 * pointer. Screen readers and touch still get the explanation; the layout
 * does not. ⛔ This function must NEVER be made to return `null` to achieve
 * that — the button's `disabled` is `reason !== null`, so a null reason
 * enables a send the server refuses. Change the rendering, never the value.
 *
 * ⚠️ THE no-editor BRANCH IS NOW UNREACHABLE FROM THE UI (2026-08-21). Every
 * caller returns `null` before reaching here when there is no assigned editor
 * — the whole surface is hidden, not explained. See `canSeeAutoEditingUi`
 * below for the owner instruction that changed this. The constant stays
 * because the SERVER still quotes it as the HAND_OFF refusal
 * (`PATCH /api/posts/[id]`), which a stale tab or a direct API call can still
 * hit, and the branch stays because it must fire if a caller ever renders
 * without the visibility check.
 *
 * Order matters — the FIRST unmet condition is the one worth saying:
 *   1. no editor assigned  → nothing else can help until that changes
 *   2. no clips attached   → the editor exists, the footage does not yet
 */
export const SEND_CLIPS_NO_EDITOR_REASON =
  "No editor assigned yet — ask your community admin to assign you one.";

export const SEND_CLIPS_NO_VIDEO_REASON =
  "Attach your clips to this post first, then send them to your editor.";

/**
 * NO DESTINATION AT ALL — no assigned editor AND not pool-eligible.
 *
 * The `PATCH /api/posts/[id]` HAND_OFF 403 (2026-08-27). It replaced
 * `SEND_CLIPS_NO_EDITOR_REASON` there because that sentence became a LIE for
 * the creator who now hits this: a FREE or LITE creator is refused on their
 * PLAN, and telling them to ask their admin for an assignment sends them to
 * chase something that would not unblock the pool either.
 *
 * `SEND_CLIPS_NO_EDITOR_REASON` above is untouched and still correct where it
 * is still used: the client-side "you have no editor yet" explanation.
 */
export const SEND_CLIPS_NO_DESTINATION_REASON =
  "Editing is on the Pro and Max plans. Upgrade, or ask your community admin to assign you an editor.";

export function sendClipsRefusalReason(opts: {
  readonly hasAssignedEditor: boolean;
  readonly hasVideo: boolean;
}): string | null {
  if (!opts.hasAssignedEditor) return SEND_CLIPS_NO_EDITOR_REASON;
  if (!opts.hasVideo) return SEND_CLIPS_NO_VIDEO_REASON;
  return null;
}

/**
 * ── WHO SEES ANY CLIP-SUBMISSION SURFACE AT ALL ───────────────────────────
 *
 * ═══ THREE RULINGS. ALL RECORDED. THE NEWEST WINS ═════════════════════════
 *
 * 1. Owner, 2026-08-18: *"It decides ENABLED-vs-EXPLAINED, never
 *    RENDERED-vs-BLANK … a refused creator still sees the control and is told
 *    why."* Superseded by (2) for the no-destination case only.
 *
 * 2. Owner, 2026-08-21, verbatim: *"make sure if theres no editors assigned to
 *    creators htey dont see a place to submit clips for videos to be edited
 *    across all surfaces and also dont see the editing page"*. "dont see"
 *    means the DOM carries nothing, so every caller returns `null` on a false
 *    answer here and `RawClipsArea` collapses its whole card.
 *
 * 3. ⚠️ Owner, 2026-08-27, verbatim: *"on v2 though it doesnt matter if you
 *    have an assigned editor vs not, you as the creator should be able to
 *    submit videos to either your assigned editor or to Ripple editors"*.
 *    This SUPERSEDES (2)'s *input*, not its *shape*. Hiding is still the
 *    answer when there is no destination — but "no assigned editor" is no
 *    longer the same thing as "no destination", because a pool-eligible
 *    creator's destination is the Ripple editor pool.
 *
 * The "explain, don't blank" rule of (1) SURVIVES for every other refusal —
 * most of all `SEND_CLIPS_NO_VIDEO_REASON`, where the creator HAS a
 * destination and can fix the problem from where they are standing. Do not
 * generalise the hiding into "hide everything that is refused".
 *
 * ── The two inputs, and why they are still an AND ─────────────────────────
 *
 * 1. `canUseEditing` — ⚠️ THE SERVER'S ANSWER, OFF THE WIRE
 *    (`SendClipsAccess.allowed`), NOT a fact the client re-derives. It used to
 *    be `hasAssignedEditor`, a copy of the server's one-armed rule; the rule
 *    now has two arms (assignment OR pool-eligible plan) and a copy of a
 *    two-armed rule is a copy that drifts. Passing the answer instead of the
 *    inputs is what keeps ONE predicate in ONE place.
 * 2. `autoEditingEnabled` — the creator's own switch. Owner, 2026-08-18:
 *    *"have auto editing as a toggle thats on by defualt, if they turn it off
 *    uploading clips disapears"*.
 *
 * Both must be true. Either one false hides the surface; only the SECOND is
 * a preference, and neither is explained away with a disabled control.
 *
 * It lives HERE rather than beside `canUseEditing` because that module
 * imports `@/lib/prisma` and is therefore server-only; this file has no
 * imports at all and is safe in a client bundle.
 *
 * `autoEditingEnabled` DEFAULTS to true so an unmigrated caller (or a payload
 * that predates the column) keeps today's behaviour instead of silently
 * hiding the feature — the column itself defaults true for the same reason.
 *
 * ⚠️ `canUseEditing` has NO default and must never get one: it is an
 * authorization answer, and an unread payload must fail CLOSED. Callers guard
 * on `access.status === "ready"` before reaching here.
 */
export function canSeeAutoEditingUi(
  canUseEditing: boolean,
  autoEditingEnabled: boolean = true,
): boolean {
  return canUseEditing && autoEditingEnabled;
}

/**
 * ── RIPPLE'S OWN EDITOR POOL, AS A DESTINATION ────────────────────────────
 *
 * Owner, 2026-08-27: *"…submit videos to either your assigned editor or to
 * Ripple editors"*. "Ripple editors" is the owner's own name for the pool and
 * is what the picker shows; it is NOT a user id, so it can never collide with
 * one (an `EditorAssignment.editorUserId` is a cuid2 and never contains ":").
 *
 * The pool is a genuinely different RAIL, not a different recipient on the
 * same one:
 *   · a NAMED editor is an org's employee, reached by `footageAction:
 *     "HAND_OFF"`, and costs the creator nothing — the org pays them;
 *   · RIPPLE EDITORS are ours, reached by an `EditRequest`
 *     (lib/editor/requests.ts), and cost 4 credits charged at submit inside
 *     `createEditRequest`'s own transaction.
 * `PATCH /api/posts/[id]` routes on this value and takes the second rail, so
 * a pool send can never be raised free. See that route's HAND_OFF branch.
 */
export const RIPPLE_POOL_TARGET = "ripple:pool";

/** The owner's words. The label in the destination picker. */
export const RIPPLE_POOL_LABEL = "Ripple editors";

/**
 * ── Two areas, not one control ────────────────────────────────────────────
 *
 * Owner, 2026-08-18: *"there should be an area for clips uplaod vs final video
 * upload it should be differentiated"*. The screenshot showed one "Video /
 * Click or drag to upload" box with "Send clips to {Name}" dangling under it,
 * so raw footage headed for an editor and a finished cut headed for TikTok
 * were the same control with the same label.
 *
 * The post still has ONE footage slot (`ScheduledPost.videoId`) and that is
 * not a bug to paper over — the editor's cut comes back on a SEPARATE field
 * (`ScheduledPost.editedVideoId`), so the slot genuinely holds "the creator's
 * file" either way. What differs is INTENT, so the UI names the intent: two
 * headed areas, each saying what happens to the file you put in it.
 *
 * The strings live here so the composer step, the planner slide-out and the
 * post page cannot drift into three different names for the same two things.
 */
export const FINAL_VIDEO_AREA_TITLE = "Final video";

export const RAW_CLIPS_AREA_TITLE = "Raw clips for your editor";

/**
 * ⛔ NEITHER AREA CARRIES SUBTEXT ANY MORE, AND NEITHER GETS IT BACK.
 *
 * Owner, 2026-08-31, one screenshot per line, each captioned *"remove the
 * subtext"*. Two of those screenshots were these areas:
 *   · under "Final video"           "Already cut and ready to publish. ..."
 *   · under "Raw clips for your editor"  "Not cut yet. Hand the footage ..."
 *
 * The two TITLES are the difference, so the sentences were restating the
 * heading. `FINAL_VIDEO_AREA_HINT` and `rawClipsAreaHint()` are deleted, and
 * `UploadArea` no longer takes a `hint` prop at all, so there is nowhere for a
 * replacement sentence to land without a deliberate re-add. Guarded by
 * `__tests__/copy/subtext-removed-2026-08-31.test.ts`.
 */

// ═══════════════════════════════════════════════════════════════════════════
// AFTER THE SEND — "AWAITING FINAL VIDEO"
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Owner, 2026-08-27, verbatim: *"when I say sent to editors the whole section
 * should transform to 'awaiting final video' with good ui right now im able to
 * hit send clips to editor multiple times, also make sure to change this in the
 * plannign flow too aswell as the slideout, also mention how it'll be back
 * within 24 hours"*.
 *
 * ═══ WHY THE COPY LIVES HERE AND THE CLOCK DOES NOT ════════════════════════
 * The 24-hour sentence is NOT written here. It is `EDITOR_DELIVERY_PROMISE` in
 * `lib/editor/windows.ts`, derived from `EDIT_REQUEST_DELIVERY_WINDOW_MS` — the
 * constant the sweep actually measures against. This module states WHERE the
 * clips are; that one states HOW LONG, and it keeps the load-bearing half of
 * the owner's earlier instruction: the clock starts when an editor TAKES the
 * job, not when the creator presses send. A second hand-written "back in 24
 * hours" here is exactly how a promise starts outliving the timeout behind it.
 *
 * ⚠️ THE SECTION IS REPLACED, NOT APPENDED TO. `RawClipsArea` renders this
 * INSTEAD OF `ClipsHandoffPanel` and its send control, which is what makes the
 * repeat press the owner reported impossible on every surface that mounts the
 * card: there is no button in the DOM to press. Hiding only the button would
 * leave a live drop zone feeding a job already gone.
 */
export const AWAITING_FINAL_VIDEO_TITLE = "Awaiting final video";

/** Where the clips went, naming the destination when there is one. */
export function awaitingFinalVideoNote(
  destinationName: string | null | undefined,
): string {
  const name = destinationName?.trim();
  return name
    ? `Your clips are with ${name}. Nothing else to do here: the finished video comes back onto this post.`
    : "Your clips are with your editor. Nothing else to do here: the finished video comes back onto this post.";
}

/** Has anybody picked it up yet? Two different waits, said differently. */
export const AWAITING_CLAIMED_NOTE = "An editor has taken this job and is cutting it now.";
export const AWAITING_UNCLAIMED_NOTE = "No editor has taken the job yet.";

/**
 * ⚠️ THE CANCEL IS AVAILABLE-ONLY, AND THAT IS THE SERVER'S RULE, NOT A UI
 * PREFERENCE. `cancelEditRequestByCreator` (lib/editor/requests.ts) does an
 * atomic CAS on `status = AVAILABLE AND editorUserId IS NULL`; once an editor
 * has claimed it the update matches nothing and the route answers 409. So the
 * button is offered on exactly the state the server accepts, and this sentence
 * is what stands in its place otherwise. Widening the button without widening
 * that CAS would be an enabled control the server refuses.
 */
export const CANCEL_JOB_LABEL = "Cancel job";
export const CANCEL_JOB_CONFIRM_LABEL = "Yes, cancel it";
export const CANCEL_JOB_BLOCKED_NOTE =
  "An editor has already taken this job, so it can no longer be cancelled. Ask for changes once the cut comes back.";

/** What cancelling does, said BEFORE it is done. */
export function cancelJobConfirmNote(refundCredits: number | null): string {
  return refundCredits && refundCredits > 0
    ? `This takes the job back from the editors and returns your ${refundCredits} credit${refundCredits === 1 ? "" : "s"}. Your clips stay on this post.`
    : "This takes the job back from the editors. Your clips stay on this post.";
}
