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
 * ⚠️ It hides on ONE input only: the creator's own auto-editing switch. That
 * is the single case where the control inside also renders nothing, so the
 * heading would otherwise be a titled empty box.
 *
 * It must NOT hide on a missing assigned editor. That case is the whole point
 * of the "never blank, always explain" rule this area has broken twice: the
 * control inside still renders, disabled, with `SEND_CLIPS_NO_EDITOR_REASON`
 * next to it, and hiding the heading would take the explanation off screen.
 * `canSeeAutoEditingUi` is NOT the predicate here for exactly that reason.
 */
import type { ReactNode } from "react";
import { Scissors } from "lucide-react";
import { ClipsHandoffPanel } from "@/components/posts/ClipsHandoffPanel";
import {
  RAW_CLIPS_AREA_TITLE,
  rawClipsAreaHint,
} from "@/lib/editor/send-clips-copy";
import { useSendClipsAccess } from "@/components/posts/SendClipsAccess";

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
  if (access.status !== "ready") return null;
  if (!access.autoEditingEnabled) return null;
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
