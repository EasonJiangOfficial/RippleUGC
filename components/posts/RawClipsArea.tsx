"use client";

/**
 * The headed "Raw clips for your editor" area.
 *
 * Owner, 2026-08-18: *"there should be an area for clips uplaod vs final video
 * upload it should be differentiated"*. On the planner slide-out the hand-off
 * button hung directly under the "Video / Click or drag to upload" box with no
 * heading between them, so unedited footage and a finished cut read as the
 * same upload. This is the heading.
 *
 * ⚠️ It hides on THREE inputs:
 *
 * 1. NO DESTINATION. Owner, 2026-08-21: *"make sure if theres no editors
 *    assigned to creators htey dont see a place to submit clips for videos to
 *    be edited across all surfaces"*.
 *
 *    ⚠️ THE INPUT WAS NARROWED ON 2026-08-27, THE RULE WAS NOT. Owner: *"it
 *    doesnt matter if you have an assigned editor vs not, you as the creator
 *    should be able to submit videos to either your assigned editor or to
 *    Ripple editors"*. So the guard reads the SERVER's `access.allowed`
 *    (`canUseEditing` — an assignment OR a pool-eligible plan), not
 *    `access.hasAssignedEditor`. A pool-eligible creator with no assignment
 *    has somewhere to send clips and therefore gets the card.
 *
 *    ⚠️ THIS REVERSES WHAT THIS DOCBLOCK USED TO SAY. It read: *"It must NOT
 *    hide on a missing assigned editor … the control inside still renders,
 *    disabled, with `SEND_CLIPS_NO_EDITOR_REASON` next to it, and hiding the
 *    heading would take the explanation off screen. `canSeeAutoEditingUi` is
 *    NOT the predicate here for exactly that reason."* That was the 2026-08-18
 *    ruling and it is superseded: "dont see" means nothing in the DOM, so
 *    there is no explanation left to keep on screen, and a heading with an
 *    empty box under it is the hollow shell this guard exists to prevent.
 *    `canSeeAutoEditingUi` IS the predicate here now, the same one
 *    `SendClipsToEditorButton` uses, so the card and its control can never
 *    disagree about whether this surface exists.
 *
 * 2. The creator's own auto-editing switch — folded into the same
 *    `canSeeAutoEditingUi` call, which is the AND of both.
 *
 * 3. The post already carries its FINAL video — see {@link hasFinalVideo}.
 *    Owner, 2026-08-20: *"after a video is scheduled with the final video the
 *    editor thing with upload clips shouldnt show up on the sideout at all it
 *    just doesnt make sense because the final vid has obviously been edited and
 *    uploaded already"*. Offering to send raw clips to an editor for a post
 *    whose cut is finished is incoherent, and the hand-off toggle inside used
 *    to re-render ON (it is local state with nothing persisted), so a creator
 *    who switched it off at scheduling time came back to it switched on.
 *    Removing the block removes the toggle, which is why this fixes the drift
 *    without a column that would retro-stamp every existing row.
 *
 * The "never blank, always explain" rule this area has broken twice still
 * holds for every OTHER refusal — most of all "you have not attached clips
 * yet", which the creator can fix from where they are standing. It no longer
 * holds for "you have no editor", which they cannot.
 */
import { useCallback, useRef, useState, type ReactNode } from "react";
import { Scissors } from "lucide-react";
import { ClipsHandoffPanel } from "@/components/posts/ClipsHandoffPanel";
import { AwaitingFinalVideoCard } from "@/components/posts/AwaitingFinalVideoCard";
import {
  RAW_CLIPS_AREA_TITLE,
  canSeeAutoEditingUi,
} from "@/lib/editor/send-clips-copy";
import { useSendClipsAccess } from "@/components/posts/SendClipsAccess";
import { isOutAtEditor, hasUnacceptedEdit } from "@/lib/posts/editor-hold";
import {
  AwaitingEditorRefreshProvider,
  useAwaitingEditor,
} from "@/components/posts/use-awaiting-editor";

/** The ScheduledPost columns that decide whether editing is finished. */
export interface FinalVideoRow {
  readonly creativePhase?: string | null;
  readonly editClaimDueAt?: Date | string | null;
  readonly editDeliveryDueAt?: Date | string | null;
  readonly videoId?: string | null;
  readonly editedVideoId?: string | null;
}

/**
 * Does this post already carry its FINAL video?
 *
 * "Has a final video" is NOT "has any video", and getting that wrong hides the
 * block from creators who still need it. The two negative clauses come from
 * `lib/posts/editor-hold.ts`, which is the authority on whether a post is held
 * and is imported rather than restated:
 *
 *   - `isOutAtEditor` — the post is AT an editor (a named job clock is set;
 *     the Editing column alone is only a label).
 *     Raw clips are the whole point of that state, so the block must stay even
 *     if some earlier cut is attached.
 *   - `hasUnacceptedEdit` — the editor delivered a cut the creator has not
 *     accepted (`editedVideoId` set and `videoId !== editedVideoId`). The post
 *     is HELD and the creator still has a decision to make, so the block stays.
 *
 * Everything else with a `videoId` is done with editing: either the creator
 * accepted the editor's cut (`videoId === editedVideoId`) or they attached a
 * finished video themselves and never used an editor at all. Hide it.
 *
 * A post with no `videoId` is never final, whatever its phase.
 */
export function hasFinalVideo(row: FinalVideoRow): boolean {
  if (!row.videoId) return false;
  if (isOutAtEditor(row)) return false;
  if (hasUnacceptedEdit(row)) return false;
  return true;
}

export function RawClipsArea({
  children,
  postId,
  ensurePostId,
  showSendToggle = true,
}: {
  readonly children: ReactNode;
  /**
   * The post the files hang off. When given, this area renders the FULL
   * multi-file hand-off (drag and drop, mixed types, the per-post send toggle)
   * with `children` as the send control inside it.
   *
   * Optional so the surfaces that have not been given a post id yet keep
   * rendering exactly what they render today: the heading plus the control.
   * Owner 2026-08-19: *"theres not even an option to drag files to upload to
   * send to editor"* — a caller that omits this still has that gap, so pass it.
   */
  readonly postId?: string | null;
  /** Creates the post on demand for a draft that does not exist yet. */
  readonly ensurePostId?: () => Promise<string | null>;
  /** Passed to the hand-off panel: false on the Editing page, where the
   *  hand-off is the whole point and a switch for it is noise. */
  readonly showSendToggle?: boolean;
}) {
  const access = useSendClipsAccess();
  const [createdDraftId, setCreatedDraftId] = useState<string | null>(null);
  const draftCreationInFlight = useRef(false);
  const panelMounted = useRef(postId === null);

  const ensurePanelPostId = useCallback(async () => {
    if (!ensurePostId) return null;
    draftCreationInFlight.current = true;
    try {
      const id = await ensurePostId();
      setCreatedDraftId(id);
      return id;
    } finally {
      draftCreationInFlight.current = false;
    }
  }, [ensurePostId]);

  /**
   * ⚠️ ONE READ OF THE ROW, NOT TWO. This used to hold its own
   * `/api/posts/[id]` fetch for `hasFinalVideo`; `useAwaitingEditor` reads the
   * same row for the same reason (the named-editor rail lives in the job
   * clocks on that row), so the row comes back from the hook and the second
   * request is gone.
   *
   * `null` = not known yet, and the card renders NOTHING then. Showing the
   * block and pulling it away is the flash the owner complained about, and it
   * is the same rule that keeps a half-loaded answer from flashing an uploader
   * over a job that has already gone to an editor.
   */
  const editing = useAwaitingEditor(postId, access.editorName ?? null);
  const finalVideo = editing.loading
    ? null
    : editing.post
      ? hasFinalVideo(editing.post)
      : false;
  // Creating this card's current draft changes null -> id before the file
  // picker resumes. Keep its already-mounted upload queue alive while the new
  // row is read; otherwise cleanup cancels the rest of a multi-file selection.
  // An initial real post and an id -> id switch still wait behind the read, so
  // final/awaiting posts never flash a live uploader.
  const loadingCreatedDraft =
    editing.loading &&
    postId != null &&
    createdDraftId === postId;
  // Before ensurePostId returns there is no safe way to identify a new prop
  // id as its result. Preserve the component instance, but render no uploader;
  // the exact returned id above decides whether it may become visible.
  const preserveHiddenDraftPanel =
    draftCreationInFlight.current && postId != null && createdDraftId !== postId;
  const postIdentityPending =
    postId != null && editing.resolvedPostId !== postId;
  const hidePreservedShell =
    preserveHiddenDraftPanel || (postIdentityPending && !loadingCreatedDraft);

  if (access.status !== "ready") return null;
  // No assigned editor, or the creator switched auto editing off. Either way
  // the whole card goes, not just the control inside it — see the docblock.
  if (!canSeeAutoEditingUi(access.allowed, access.autoEditingEnabled))
    return null;
  // The post is finished with editing, or we do not know yet.
  if (
    postId !== undefined &&
    finalVideo !== false &&
    !loadingCreatedDraft &&
    !(panelMounted.current && hidePreservedShell)
  )
    return null;

  // ── THE CUT IS BACK AND UNDECIDED ─────────────────────────────────────────
  //
  // Owner, 2026-08-27: they pressed send on a post whose pool request was
  // already DELIVERED and were told "Clips sent to Ripple editors" every time,
  // while the database gained no request and no charge. Their post reached
  // here because `hasFinalVideo` deliberately KEEPS this block on an
  // unaccepted cut (reason 3 in the docblock above) — a rule written for the
  // NAMED rail, where there is no `EditRequest` at all.
  //
  // It does not survive contact with the pool rail: a DELIVERED request means
  // the job ran, 4 credits were spent, and the only thing left to do with this
  // post is accept or reject the cut — which is the FINAL VIDEO section, right
  // below this one. An uploader and a send button here are an offer to start
  // work that has already been done and that the server now refuses
  // (`REQUEST_ALREADY_FINISHED`).
  //
  // This NARROWS the 2026-08-20 rule on a fact that rule never had, rather
  // than reversing it: the named rail has no request, so `finished` is false
  // there and its block still stays exactly as ruled.
  if (!hidePreservedShell && editing.finished) return null;

  // THE WHOLE SECTION, REPLACED. Not the heading plus a notice under a live
  // drop zone: the heading names an upload that is no longer the thing to do.
  //
  // Owner, 2026-08-27: *"when I say sent to editors the whole section should
  // transform to 'awaiting final video' … right now im able to hit send clips
  // to editor multiple times"*. Both halves are one edit: the uploader, the
  // file list and the send control are `children` and the panel below, and
  // this branch renders NEITHER. There is no button left to press twice and no
  // drop zone still feeding a job that has already gone.
  if (!hidePreservedShell && editing.awaiting) {
    return (
      <AwaitingFinalVideoCard
        claimed={editing.claimed}
        destinationName={editing.destinationName}
        creditsCharged={editing.creditsCharged}
        deadlineLabel={editing.deadlineLabel}
        onCancel={editing.cancel}
        cancelling={editing.cancelling}
      />
    );
  }

  panelMounted.current = true;

  // THE SEND CONTROL IS `children`, SO IT NEEDS A WAY BACK IN. Wrapping the
  // section hands `refresh` to whatever the caller put inside it, and this
  // component's next render then takes the `editing.awaiting` branch above
  // instead of drawing another uploader over a job that has left. Without it
  // nothing re-reads until a manual reload — see use-awaiting-editor.ts.
  return (
    <AwaitingEditorRefreshProvider value={editing.refresh}>
    <section
      data-testid="raw-clips-area"
      hidden={hidePreservedShell}
      className="mt-3 rounded-md border border-themed p-3"
    >
      <h3 className="mb-2 flex items-center gap-2 text-[13px] font-medium text-themed">
        <Scissors className="h-3.5 w-3.5 text-themed-muted" />
        {RAW_CLIPS_AREA_TITLE}
      </h3>
      {/* ⛔ No hint sentence under the heading. Owner, 2026-08-31:
          *"remove the subtext"*. The destination is named by the picker
          below, which is the control that actually decides it. */}
      {postId === undefined ? (
        children
      ) : (
        <ClipsHandoffPanel
          postId={postId}
          ensurePostId={ensurePostId ? ensurePanelPostId : undefined}
          hidden={hidePreservedShell}
          showSendToggle={showSendToggle}
        >
          {children}
        </ClipsHandoffPanel>
      )}
    </section>
    </AwaitingEditorRefreshProvider>
  );
}
