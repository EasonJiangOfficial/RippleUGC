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
import { EditorClipAssets } from "@/components/editor/EditorClipAssets";

export interface ReadOnlyPostDetailProps {
  readonly post: ViewerPlannerPost | null;
  readonly open: boolean;
  readonly onClose: () => void;
  /**
   * When set, the detail also lists EVERY file the creator handed over for this
   * post, each with a download. Built as `/api/editor/posts/{id}/edit-assets`.
   *
   * A FUNCTION of the post id, not a flag, because this component is also used
   * by leader surfaces that are not editors and would get a 403 from that
   * endpoint. Passing it is an explicit statement that the viewer is an editor
   * with an assignment; the endpoint re-checks that anyway and is the authority.
   */
  readonly assetsEndpoint?: (postId: string) => string;
}

const STATE_LABEL: Record<ViewerEditorState, { label: string; className: string }> = {
  NOT_STARTED: {
    label: "Not started editing",
    className: "bg-[color-mix(in_srgb,var(--foreground)_8%,transparent)] text-[var(--text-muted)]",
  },
  IN_PROGRESS: {
    label: "Editing",
    className: "bg-[color-mix(in_srgb,var(--color-primary)_15%,transparent)] text-[var(--link)]",
  },
  DONE: {
    label: "Done",
    className: "bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)] text-[var(--color-success)]",
  },
};

function formatScheduled(iso: string): string {
  try {
    return format(parseISO(iso), "MMM d, yyyy · h:mm a");
  } catch {
    return iso;
  }
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-themed-dim">
      {children}
    </p>
  );
}

export function ReadOnlyPostDetail({
  post,
  open,
  onClose,
  assetsEndpoint,
}: ReadOnlyPostDetailProps) {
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

  const badge = STATE_LABEL[post.editorState] ?? STATE_LABEL.NOT_STARTED;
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
          <div className="aspect-video w-full overflow-hidden rounded-xl bg-black/80">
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
              <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-white/50">
                <Film className="h-9 w-9" />
                <span className="text-xs">No video uploaded yet</span>
              </div>
            )}
          </div>
        </div>

        {/* ── Everything else the creator handed over ────────────────────
            The post's ONE video above is no longer the whole job: a brief is
            several clips plus stills and a sound bed. Without this list an
            editor opens a multi-file hand-off and sees one file. */}
        {assetsEndpoint ? (
          <div>
            <SectionLabel>Clips, photos and sounds from the creator</SectionLabel>
            <EditorClipAssets endpoint={assetsEndpoint(post.id)} />
          </div>
        ) : null}

        {/* Status + schedule + edit time. */}
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-medium ${badge.className}`}
          >
            {badge.label}
          </span>
          <span className="inline-flex items-center gap-1 text-[11px] text-themed-dim">
            <CalendarDays className="h-3 w-3" />
            {formatScheduled(post.scheduledAt)}
          </span>
          {editTime && (
            <span className="inline-flex items-center gap-1 text-[11px] text-themed-muted">
              <Clock className="h-3 w-3" />
              {editTime}
            </span>
          )}
        </div>

        {/* Caption (read-only). */}
        <div>
          <SectionLabel>Caption</SectionLabel>
          <p className="whitespace-pre-wrap rounded-lg border border-themed bg-[var(--surface-secondary)] p-3 text-sm text-themed">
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
          <p className="whitespace-pre-wrap rounded-lg border border-themed bg-[var(--surface-secondary)] p-3 text-sm text-themed-muted">
            {post.script?.trim() || "No script yet."}
          </p>
        </div>

        {/* Reference video (inspiration) — playable/viewable, read-only. */}
        <div>
          <SectionLabel>Reference</SectionLabel>
          {referenceLinked && snapshot && embed ? (
            <div className="space-y-2">
              <div className="aspect-video w-full overflow-hidden rounded-xl bg-black/80">
                <EmbedFrame
                  embed={embed}
                  snapshot={snapshot}
                  externalUrl={snapshot.videoUrl ?? snapshot.postUrl}
                />
              </div>
              {snapshot.title?.trim() && (
                <p className="truncate text-xs text-themed-muted">{snapshot.title}</p>
              )}
            </div>
          ) : (
            <p className="rounded-lg border border-themed bg-[var(--surface-secondary)] p-3 text-xs text-themed-dim">
              No reference video linked.
            </p>
          )}
        </div>
      </div>
    </Modal>
  );
}
