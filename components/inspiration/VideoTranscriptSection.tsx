"use client";

/**
 * VideoTranscriptSection — the script/transcript block for the inspiration
 * slide-outs, rendered FULL-WIDTH beneath the video + insights columns.
 *
 * ## Why it is its own component, and why it is full-width
 *
 * The transcript used to live inside VideoInsightsPanel, which sits in the
 * RIGHT column of a two-column slide-out whose left column is a fixed 280px
 * portrait video. At the old `max-w-3xl` panel width that left the transcript
 * roughly 400px of prose measure inside a 224px-tall scroll box — the owner's
 * word for it was "cramped", twice, on both slide-outs.
 *
 * Prose is the one thing in these panels that actually wants width. Stat tiles,
 * a caption, and a hashtag row are all happy in a narrow column; a script is
 * not. So the transcript is hoisted OUT of the insights column and spans the
 * full panel, and the panels themselves widened to `max-w-5xl`.
 *
 * Keeping it a separate component (rather than a third section inside
 * VideoInsightsPanel) is what makes "full width" expressible at all: a child of
 * the right-hand column cannot span its parent's sibling.
 *
 * ## `actions`
 *
 * AddToPlannerSlideout has an interactive "Get transcript" control that
 * VideoPreviewSlideout does not. Rather than teach this component about
 * transcription, the caller passes whatever control it wants rendered in the
 * header row. This component stays presentational — it fetches nothing.
 */
import React from "react";
import { FileText } from "lucide-react";
import { normalizeScriptSentences } from "@/lib/planner/script-sentences";

export interface VideoTranscriptSectionProps {
  /**
   * The script text, or null when there is none to show. A null transcript
   * with no `actions` and no `children` renders NOTHING — an empty bordered
   * box labelled "Script" is worse than the absence of a section.
   */
  readonly transcript: string | null;
  /** Optional control rendered at the right of the header row. */
  readonly actions?: React.ReactNode;
  /** Optional extra content below the transcript (status lines, errors). */
  readonly children?: React.ReactNode;
  /**
   * Heading. "Script" by default: that is the owner's word for it, and it is
   * what the planner calls the same text once a draft is created.
   */
  readonly title?: string;
}

export function VideoTranscriptSection({
  transcript,
  actions,
  children,
  title = "Script",
}: VideoTranscriptSectionProps) {
  // Nothing to say and nothing to offer — render nothing at all.
  if (!transcript && !actions && !children) return null;

  return (
    <div
      className="space-y-2 border-t border-themed pt-4"
      data-testid="video-transcript-section"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-1.5">
          <FileText className="h-3.5 w-3.5 text-themed-dim" />
          <span className="text-[10px] font-semibold uppercase tracking-wider text-themed-dim">
            {title}
          </span>
        </div>
        {actions}
      </div>

      {transcript && (
        // Bounded and independently scrollable so a long script can't push the
        // slide-out's own scroll height out; `max-w-3xl` keeps the MEASURE
        // readable on a wide panel — full-bleed prose across 1024px is its own
        // kind of unreadable, so widening the container is not the same as
        // widening the line length.
        <div
          className="max-h-72 overflow-y-auto rounded-card border border-themed bg-[var(--surface-hover)] p-4"
          data-testid="video-transcript-scroll"
        >
          <pre
            data-testid="video-transcript-text"
            className="max-w-3xl whitespace-pre-wrap font-sans text-[13px] leading-relaxed text-themed-muted"
          >
            {/* Display-only reflow — one sentence per line. The stored
                transcript itself is never mutated. */}
            {normalizeScriptSentences(transcript)}
          </pre>
        </div>
      )}

      {children}
    </div>
  );
}
