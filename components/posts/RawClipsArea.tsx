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
import {
  RAW_CLIPS_AREA_TITLE,
  rawClipsAreaHint,
} from "@/lib/editor/send-clips-copy";
import { useSendClipsAccess } from "@/components/posts/SendClipsAccess";

export function RawClipsArea({ children }: { readonly children: ReactNode }) {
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
        {rawClipsAreaHint(access.editorName)}
      </p>
      {children}
    </section>
  );
}
