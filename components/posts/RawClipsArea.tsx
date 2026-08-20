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
 * ⚠️ It hides on TWO inputs only:
 *
 * 1. The creator's own auto-editing switch. That is the one case where the
 *    control inside also renders nothing, so the heading would otherwise be a
 *    titled empty box.
 *
 * 2. The post already carries its FINAL video — see {@link hasFinalVideo}.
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
 * It must NOT hide on a missing assigned editor. That case is the whole point
 * of the "never blank, always explain" rule this area has broken twice: the
 * control inside still renders, disabled, with `SEND_CLIPS_NO_EDITOR_REASON`
 * next to it, and hiding the heading would take the explanation off screen.
 * `canSeeAutoEditingUi` is NOT the predicate here for exactly that reason.
 */
import { useEffect, useState, type ReactNode } from "react";
import { Scissors } from "lucide-react";
import { ClipsHandoffPanel } from "@/components/posts/ClipsHandoffPanel";
import {
  RAW_CLIPS_AREA_TITLE,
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
  if (!access.autoEditingEnabled) return null;
  // The post is finished with editing, or we do not know yet.
  if (postId !== undefined && finalVideo !== false) return null;

  return (
    <section
      data-testid="raw-clips-area"
      className="mt-4 rounded-2xl border border-themed p-4"
    >
      <h3 className="flex items-center gap-2 text-sm font-semibold text-themed">
        <Scissors className="h-4 w-4 text-blue-500 dark:text-blue-400" />
        {RAW_CLIPS_AREA_TITLE}
      </h3>
      <p className="mt-0.5 mb-2 text-xs text-themed-dim">
        {/* With SEVERAL editors assigned there is no single name to put here:
            the choice is the picker below, and naming one editor in the
            heading while the picker names another is the contradiction this
            avoids. One editor still gets named. */}
        {rawClipsAreaHint(
          access.editors.length > 1 ? null : access.editorName,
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
