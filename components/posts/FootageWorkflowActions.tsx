"use client";

/**
 * Planner-row footage state. It renders ONE thing or nothing: a note saying the
 * post is held because an editor's cut has not been accepted. It performs no
 * mutation at all. Callers: PostPlannerTable rows.
 *
 * ── WHY THE ROW NO LONGER OFFERS "Send clips to {editor}" ──────────────────
 *
 * Owner, 2026-08-19, on a screenshot of the pill inside a planner row:
 * *"remove this from post planner rows"*.
 *
 * It stays on every OTHER surface: the planner slide-out, the Plan flow's
 * clips step, and /posts/[id]. This is deliberately a PARTIAL reversal of
 * PR #1364, which dropped a `hasVideo` gate so the control would stop
 * vanishing on plan-created rows. That fix was right and is untouched where it
 * mattered; the owner simply does not want the control in the row itself,
 * where a table cell has no room for the drop zone, the editor picker or the
 * refusal sentence that make it usable.
 *
 * ── WHY THE ROW NO LONGER OFFERS "Approve video" AT ALL ────────────────────
 *
 * Owner, 2026-09-01: *"i dont get this approve video button what does it do"*,
 * then *"remove it from the row, you cant even watch the video so how would
 * you know whether to approve it or not"*. He is right on the mechanism as
 * well as the ergonomics, and the two reasons stack:
 *
 *   1. THE ROW HAS NO PLAYER. It asked for a verdict on something the creator
 *      could not see. The verdict that matters is taken in
 *      `EditorDeliveryCard`, which mounts a real `<video>` above "Use this
 *      video" / "Request changes" / "Keep my original".
 *   2. IT NEVER MEANT WHAT IT LOOKED LIKE. The button PATCHed
 *      `{ footageAction: "APPROVE" }`, which stamps `footageApprovedAt` and
 *      NEVER touches `videoId`. `videoId` is what the publish path posts, so
 *      on a row with a delivered cut a creator pressed a green, check-marked
 *      approve button, believed they had accepted the edit, and Ripple
 *      published their RAW CLIPS. That trap was closed in August by hiding the
 *      button behind `hasUnacceptedEdit`; what is removed now is the remainder,
 *      the case where the stamp was harmless but also did nothing a creator
 *      could observe. `lib/posts/editor-hold.ts` says it in as many words:
 *      "footageApprovedAt is deliberately NOT the signal".
 *
 * ⛔ NOTHING WAS STRANDED, AND THAT WAS CHECKED RATHER THAN ASSUMED.
 * `footageApprovedAt` gates NOTHING: not the publish hold (`editor-hold.ts`
 * reads none of it), not the worker, not `lib/scheduling`. Its only reader is
 * the read-only "Approved" tag on the planner row, which still renders for
 * rows already stamped. The ACCEPTANCE decision — the one that repoints
 * `videoId` and releases the hold — was never here; it is `EditorDeliveryCard`
 * on /posts/[id], in the planner slide-out and in the /editing queue, all of
 * which play the video first.
 *
 * The server side is deliberately untouched: `footageAction: "APPROVE"` still
 * exists in the PATCH schema and `planFootageTransition` still plans it, so
 * `lib/va/brand-decision.ts` (which imports that planner for its own
 * transitions) keeps working. Only the UI stopped sending it.
 *
 * ── WHY THE HOLD BRANCH SURVIVED THE CULL ─────────────────────────────────
 * ── AND WHY THE ROW NO LONGER OFFERS "Review the edit" (owner, 2026-08-28) ─
 * *"Review this edit should not be something that pops up in the post plan a
 * row"*. The row's job is to SAY what state the post is in, not to carry the
 * decision. That is now the whole of this component's job.
 */
import type { CreativePhase } from "@/lib/planner/creative-phase";
import { hasUnacceptedEdit } from "@/lib/posts/editor-hold";

interface FootageWorkflowActionsProps {
  readonly creativePhase: CreativePhase;
  /** The row's current `videoId` — what would publish today. */
  readonly videoId?: string | null;
  /** The editor's delivered cut (`ScheduledPost.editedVideoId`). */
  readonly editedVideoId?: string | null;
}

export function FootageWorkflowActions({
  creativePhase,
  videoId,
  editedVideoId,
}: FootageWorkflowActionsProps) {
  // FILMING / NOT_STARTED renders NOTHING here. The hand-off moved off the row
  // (owner, 2026-08-19) and lives in the slide-out, the Plan flow's clips step
  // and /posts/[id]. Opening the row is one click and gives the creator the
  // drop zone, the editor picker and the reason line the cell cannot hold.
  if (creativePhase === "FILMING" || creativePhase === "NOT_STARTED") {
    return null;
  }

  // An undecided delivery is the one thing the row still has to say, and it
  // asks the SAME question the publish hold asks — `hasUnacceptedEdit`, the
  // very predicate that holds the post — so the row and the hold cannot drift.
  if (hasUnacceptedEdit({ videoId, editedVideoId })) {
    return (
      <span
        data-testid="row-delivery-hold-note"
        className="text-[10px] text-themed-dim"
      >
        Not published yet
      </span>
    );
  }

  return null;
}
