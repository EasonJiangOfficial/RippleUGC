"use client";

/**
 * ReadOnlyPostDetail — the money-free, strictly READ-ONLY post detail shown to
 * org-side staff (editors) when they click a planner row, an activity-feed item,
 * or a completed-post row (Ultra Inc 8, requirement B / G / H).
 *
 * Component-reuse, NOT a new bespoke viewer: it renders the SAME building blocks
 * the creator's `PlannerSlideout` uses for the read-only surfaces — the design
 * system `Modal` shell, the reference-video `EmbedFrame` + `deriveEmbed`
 * pipeline, and the uploaded-video `<video>` stream — driven ENTIRELY by the
 * money-free `ViewerPlannerPost` the caller already holds.
 *
 * DELIBERATELY money-safe: this component NEVER fetches `/api/posts/[id]` (which
 * returns revenue / CPM / connected accounts). There is NO write path, NO input,
 * NO mutation reachable — the only interactive elements are Close and the
 * reference's "watch on platform" external link. See the returned deviation:
 * this is the sanctioned fallback for requirement B after `PlannerSlideout` was
 * assessed as too money-coupled to safely reuse in read-only mode.
 */
import { useMemo } from "react";
import { CalendarDays, FileText, Film, Clock } from "lucide-react";
import { format, parseISO } from "date-fns";
import { Modal } from "@/components/ui/Modal";
import { EmbedFrame } from "@/components/posts/ReferenceVideoViewer";
import {
  decodeSnapshot,
  deriveEmbed,
} from "@/lib/planner/reference-video";
import type { ViewerPlannerPost } from "@/lib/planner/viewer-post";
import type { ViewerEditorState } from "@/lib/planner/viewer-post";
import { formatEditTimeLabel, readTiming } from "@/components/posts/viewerPostTiming";

export interface ReadOnlyPostDetailProps {
  readonly post: ViewerPlannerPost | null;
  readonly open: boolean;
  readonly onClose: () => void;
}

/**
 * The editor-state vocabulary, defined ONCE. `PlannerViewerBoard` carried a
 * byte-identical copy of this map (as `EDITOR_STATE_BADGE`) and imports the tag
 * from here now — it already imports this module for the detail modal, so the
 * dedupe costs no new file and no new import edge.
 *
 * V2.1 status is TYPOGRAPHIC (spec § Components → Status): a 7px square dot
 * plus a micro mono-caps label in the status colour. Never a filled pill.
 * Klein is deliberately absent — the accent means action / selection / focus /
 * links, so "Editing" takes `warn` (in flight) and "Done" takes `ok`.
 */
const EDITOR_STATE: Record<ViewerEditorState, { label: string; className: string }> = {
  NOT_STARTED: { label: "Not started editing", className: "text-themed-muted" },
  IN_PROGRESS: { label: "Editing", className: "text-[var(--color-warning)]" },
  DONE: { label: "Done", className: "text-[var(--color-success)]" },
};

export function EditorStateTag({
  state,
  className,
}: {
  readonly state: ViewerEditorState;
  readonly className?: string;
}) {
  const tone = EDITOR_STATE[state] ?? EDITOR_STATE.NOT_STARTED;
  return (
    <span
      className={`inline-flex items-center gap-1.5 font-mono text-micro uppercase ${tone.className} ${className ?? ""}`}
    >
      <span className="h-[7px] w-[7px] shrink-0 bg-current" aria-hidden="true" />
      {tone.label}
    </span>
  );
}

function formatScheduled(iso: string): string {
  try {
    return format(parseISO(iso), "MMM d, yyyy · h:mm a");
  } catch {
    return iso;
  }
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="mb-1.5 font-mono text-micro uppercase text-themed-muted">
      {children}
    </p>
  );
}

/** Read-only prose plate — hairline frame, no radius, no wash. */
const PLATE = "border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3";
/** Media letterbox — the instrument fill, so it reads the same in both themes. */
const LETTERBOX =
  "aspect-video w-full overflow-hidden border border-[var(--hairline)] bg-[var(--loud)]";

export function ReadOnlyPostDetail({ post, open, onClose }: ReadOnlyPostDetailProps) {
  const snapshot = useMemo(
    () => (post ? decodeSnapshot(post.referenceVideoSnapshot) : null),
    [post],
  );
  const embed = useMemo(
    () =>
      snapshot
        ? deriveEmbed({
            platform: snapshot.platform,
            videoUrl: snapshot.videoUrl ?? snapshot.postUrl,
          })
        : null,
    [snapshot],
  );

  if (!post) return null;

  const timing = readTiming(post);
  const editTime = formatEditTimeLabel(timing);
  const videoSrc = post.video?.url ?? (post.video?.id ? `/api/videos/${post.video.id}/stream` : null);
  const referenceLinked = Boolean(post.referenceVideoType && post.referenceVideoId);

  return (
    <Modal isOpen={open} onClose={onClose} title="Post details" size="3xl">
      <div className="max-h-[70vh] space-y-5 overflow-y-auto pr-1">
        {/* Uploaded video — playable, read-only. */}
        <div>
          <SectionLabel>Video</SectionLabel>
          <div className={LETTERBOX}>
            {videoSrc ? (
              // eslint-disable-next-line jsx-a11y/media-has-caption
              <video
                src={videoSrc}
                controls
                playsInline
                poster={post.video?.thumbnailUrl ?? undefined}
                className="h-full w-full object-contain"
              />
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-[var(--loud-muted)]">
                <Film className="h-9 w-9" />
                <span className="font-mono text-micro uppercase">
                  No video uploaded yet
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Status + schedule + edit time. */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <EditorStateTag state={post.editorState} />
          <span className="inline-flex items-center gap-1.5 font-mono text-mono-data nums text-themed-muted">
            <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
            {formatScheduled(post.scheduledAt)}
          </span>
          {editTime && (
            <span className="inline-flex items-center gap-1.5 font-mono text-mono-data nums text-themed-muted">
              <Clock className="h-3.5 w-3.5" aria-hidden="true" />
              {editTime}
            </span>
          )}
        </div>

        {/* Caption (read-only). */}
        <div>
          <SectionLabel>Caption</SectionLabel>
          <p className={`whitespace-pre-wrap text-body text-themed ${PLATE}`}>
            {post.description?.trim() || "No caption."}
          </p>
        </div>

        {/* Script (read-only). Moved here from the row per requirement A. */}
        <div>
          <SectionLabel>
            <span className="inline-flex items-center gap-1">
              <FileText className="h-3 w-3" />
              Script
            </span>
          </SectionLabel>
          <p className={`whitespace-pre-wrap text-body text-themed-muted ${PLATE}`}>
            {post.script?.trim() || "No script yet."}
          </p>
        </div>

        {/* Reference video (inspiration) — playable/viewable, read-only. */}
        <div>
          <SectionLabel>Reference</SectionLabel>
          {referenceLinked && snapshot && embed ? (
            <div className="space-y-2">
              <div className={LETTERBOX}>
                <EmbedFrame
                  embed={embed}
                  snapshot={snapshot}
                  externalUrl={snapshot.videoUrl ?? snapshot.postUrl}
                />
              </div>
              {snapshot.title?.trim() && (
                <p className="truncate text-body-sm text-themed-muted">
                  {snapshot.title}
                </p>
              )}
            </div>
          ) : (
            <p className={`text-body-sm text-themed-muted ${PLATE}`}>
              No reference video linked.
            </p>
          )}
        </div>
      </div>
    </Modal>
  );
}
