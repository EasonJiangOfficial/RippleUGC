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
import { useEffect, useState, type ReactNode } from "react";
import { Scissors } from "lucide-react";
import { ClipsHandoffPanel } from "@/components/posts/ClipsHandoffPanel";
import {
  RAW_CLIPS_AREA_TITLE,
  RIPPLE_POOL_LABEL,
  canSeeAutoEditingUi,
  rawClipsAreaHint,
} from "@/lib/editor/send-clips-copy";
import { useSendClipsAccess } from "@/components/posts/SendClipsAccess";
import { isOutAtEditor, hasUnacceptedEdit } from "@/lib/posts/editor-hold";

/** The three ScheduledPost columns that decide whether editing is finished. */
export interface FinalVideoRow {
  readonly creativePhase?: string | null;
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
 *   - `isOutAtEditor` — the post is AT an editor (`creativePhase === "EDITING"`).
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
}) {
  const access = useSendClipsAccess();

  /**
   * null = not known yet. Rendering the block and then pulling it away is the
   * flash the owner complained about, so an unknown answer renders nothing.
   *
   * ponytail: this reads the post itself rather than taking the state as a
   * prop. `PlannerSlideout` already holds `creativePhase`, `videoId` and
   * `editedVideoId` on its `ExistingPost` and could pass them for free — but it
   * is a large shared file under concurrent edit. Thread the props and delete
   * this fetch when that file is quiet.
   */
  const [finalVideo, setFinalVideo] = useState<boolean | null>(
    postId ? null : false,
  );

  useEffect(() => {
    // No post row yet (a fresh draft) — nothing can be final, so never fetch.
    if (!postId) {
      setFinalVideo(false);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/posts/${postId}`);
        if (!res.ok) {
          // FAIL OPEN. This block is the only route to send clips to an editor;
          // a flaky read must not remove it. The worst case is the block
          // showing on a finished post, which is what it did before this fix.
          if (!cancelled) setFinalVideo(false);
          return;
        }
        const post = (await res.json()) as FinalVideoRow;
        if (!cancelled) setFinalVideo(hasFinalVideo(post));
      } catch {
        if (!cancelled) setFinalVideo(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [postId]);

  if (access.status !== "ready") return null;
  // No assigned editor, or the creator switched auto editing off. Either way
  // the whole card goes, not just the control inside it — see the docblock.
  if (!canSeeAutoEditingUi(access.allowed, access.autoEditingEnabled))
    return null;
  // The post is finished with editing, or we do not know yet.
  if (postId !== undefined && finalVideo !== false) return null;

  return (
    <section
      data-testid="raw-clips-area"
      className="mt-3 rounded-md border border-themed p-3"
    >
      <h3 className="flex items-center gap-2 text-[13px] font-medium text-themed">
        <Scissors className="h-3.5 w-3.5 text-themed-muted" />
        {RAW_CLIPS_AREA_TITLE}
      </h3>
      <p className="mt-0.5 mb-2 text-[12px] text-themed-dim">
        {/* With SEVERAL editors assigned there is no single name to put here:
            the choice is the picker below, and naming one editor in the
            heading while the picker names another is the contradiction this
            avoids. One editor still gets named. */}
        {/* With no assigned editor at all the destination IS Ripple's pool,
            so name it — "your editor" would be a stranger the creator does
            not have. */}
        {rawClipsAreaHint(
          access.editors.length > 1
            ? null
            : (access.editorName ??
              (access.poolEligible ? RIPPLE_POOL_LABEL : null)),
        )}
      </p>
      {postId === undefined ? (
        children
      ) : (
        <ClipsHandoffPanel postId={postId} ensurePostId={ensurePostId}>
          {children}
        </ClipsHandoffPanel>
      )}
    </section>
  );
}
