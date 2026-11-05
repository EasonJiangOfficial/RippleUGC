"use client";

/**
 * ReadOnlyPostDetail — the money-free, strictly READ-ONLY post detail shown to
 * org-side staff (editors) when they click a planner row, an activity-feed item,
 * or a completed-post row (Ultra Inc 8, requirement B / G / H).
 *
 * Component-reuse, NOT a new bespoke viewer: it renders the SAME building blocks
 * the creator's `PlannerSlideout` uses for the read-only surfaces — the app
 * `SlideoutPanel` shell (right drawer, same as planner / AddToPlanner), the
 * reference-video `EmbedFrame` + `deriveEmbed` pipeline, and the uploaded-video
 * `<video>` stream — driven ENTIRELY by the money-free `ViewerPlannerPost` the
 * caller already holds.
 *
 * DELIBERATELY money-safe: this component NEVER fetches `/api/posts/[id]` (which
 * returns revenue / CPM / connected accounts). There is NO write path, NO input,
 * NO mutation reachable — the only interactive elements are Close and the
 * reference's "watch on platform" external link. See the returned deviation:
 * this is the sanctioned fallback for requirement B after `PlannerSlideout` was
 * assessed as too money-coupled to safely reuse in read-only mode.
 */
import { useEffect, useMemo, useState } from "react";
import { ProviderScheduleTimes } from "@/components/posts/ProviderScheduleTimes";
import { CalendarDays, FileText, Film, Clock } from "lucide-react";
import { format, parseISO } from "date-fns";
import { SlideoutPanel } from "@/components/ui/SlideoutPanel";
import { EmbedFrame } from "@/components/posts/ReferenceVideoViewer";
import {
  decodeSnapshot,
  deriveEmbed,
} from "@/lib/planner/reference-video";
import type { ViewerPlannerPost } from "@/lib/planner/viewer-post";
import type { ViewerEditorState } from "@/lib/planner/viewer-post";
import { formatEditTimeLabel, readTiming } from "@/components/posts/viewerPostTiming";
import { EditorClipAssets } from "@/components/editor/EditorClipAssets";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import type { MessageKey } from "@/lib/i18n/catalogue";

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
  /**
   * ⛳ THE ONE WRITE PATH THIS OTHERWISE READ-ONLY DRAWER CARRIES, AND IT IS
   * THE CALLER'S, NOT THIS COMPONENT'S.
   *
   * Owner, 2026-08-27: *"also put cancel job options in slidout, editing page
   * job slideout and component, and the planning flow"*. The drawer had none:
   * a creator could open a job, read every fact about it and have no way to
   * take it back without closing the drawer and finding the row again.
   *
   * It is a SLOT rather than a `onCancel` prop on purpose. `/editing` already
   * renders exactly this set of per-job controls beside the row
   * (`EditingQueueView`'s `RowActions` — accept, ask for changes, pull it
   * back, send), each with its own gating, its own copy and its own server
   * route. Threading a second cancel through here would be a second way to
   * cancel one job, which is how a refund path and a charge path drift apart.
   * The caller hands the SAME node down, so the drawer and the row can never
   * offer different actions for one job.
   *
   * Absent, the drawer is exactly as read-only as it was.
   */
  readonly actions?: React.ReactNode;
}

/**
 * ⚠️ `label` IS THE ENGLISH FALLBACK, NOT THE RENDERED STRING. `EditorStateTag`
 * reads `labelKey` through `useEditorT`, which resolves to exactly this word
 * outside `EditorLocaleProvider` (every creator and org-leader mount), so those
 * surfaces are byte-identical and only the editor shell changes language.
 */
const STATE_LABEL: Record<
  ViewerEditorState,
  { label: string; labelKey: MessageKey<"workspace">; className: string }
> = {
  NOT_STARTED: {
    label: "Not started editing",
    labelKey: "planner.state.notStarted",
    className: "bg-[color-mix(in_srgb,var(--foreground)_8%,transparent)] text-[var(--text-muted)]",
  },
  IN_PROGRESS: {
    label: "Editing",
    labelKey: "planner.state.inProgress",
    className: "bg-[color-mix(in_srgb,var(--color-primary)_15%,transparent)] text-[var(--link)]",
  },
  DONE: {
    label: "Done",
    labelKey: "planner.state.done",
    className: "bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)] text-[var(--color-success)]",
  },
};

/** Media letterbox — the frame both the video and the reference share. */
const LETTERBOX = "aspect-video w-full overflow-hidden rounded-xl bg-[var(--loud)]";

export function EditorStateTag({
  state,
  className,
}: {
  readonly state: ViewerEditorState;
  readonly className?: string;
}) {
  const t = useEditorT("workspace");
  const tone = STATE_LABEL[state] ?? STATE_LABEL.NOT_STARTED;
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${tone.className} ${className ?? ""}`}
    >
      {t(tone.labelKey)}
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
    <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
      {children}
    </p>
  );
}

export function ReadOnlyPostDetail({
  post,
  open,
  onClose,
  assetsEndpoint,
  actions,
}: ReadOnlyPostDetailProps) {
  // Keep the last post so SlideoutPanel can finish its slide-out exit after
  // the caller clears `post` (same retain pattern as AddToPlannerSlideout).
  const [rendered, setRendered] = useState<ViewerPlannerPost | null>(post);
  if (post !== null && post !== rendered) setRendered(post);

  const t = useEditorT("workspace");
  const visible = open && post !== null;
  useEffect(() => {
    if (open && post === null) onClose();
  }, [open, post, onClose]);

  const snapshot = useMemo(
    () => (rendered ? decodeSnapshot(rendered.referenceVideoSnapshot) : null),
    [rendered],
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

  const badge = rendered
    ? (STATE_LABEL[rendered.editorState] ?? STATE_LABEL.NOT_STARTED)
    : STATE_LABEL.NOT_STARTED;
  const timing = rendered ? readTiming(rendered) : null;
  const editTime = timing ? formatEditTimeLabel(timing, t) : null;
  const videoSrc = rendered
    ? rendered.video?.url ??
      (rendered.video?.id ? `/api/videos/${rendered.video.id}/stream` : null)
    : null;
  const referenceLinked = Boolean(
    rendered?.referenceVideoType && rendered.referenceVideoId,
  );

  return (
    <SlideoutPanel
      open={visible}
      onClose={onClose}
      title="Post details"
      width="max-w-3xl"
    >
      {rendered ? (
      <div className="space-y-5">
        {/* WHAT THE VIEWER CAN DO, ABOVE THE FACTS. The decision this drawer
            was opened to take should not be below a video, a caption, a script
            and two file trays. */}
        {actions ? (
          <div data-testid="read-only-post-detail-actions">{actions}</div>
        ) : null}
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
                poster={rendered.video?.thumbnailUrl ?? undefined}
                className="h-full w-full object-contain"
              />
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-[var(--loud-muted)]">
                <Film className="h-9 w-9" />
                <span className="text-[11px] font-semibold uppercase tracking-[0.14em]">
                  No video uploaded yet
                </span>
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
            <EditorClipAssets endpoint={assetsEndpoint(rendered.id)} />
          </div>
        ) : null}

        {/* The creator's brief for this hand-off. Neutral, not the warning
            tint: it is direction, not a problem. Above any revision note,
            because it was written first and the revision builds on it. */}
        {rendered.handOffNote?.trim() ? (
          <div>
            <SectionLabel>{t("handOffNote.fromCreator")}</SectionLabel>
            <p
              data-testid="viewer-handoff-note"
              className="whitespace-pre-wrap break-words rounded-lg border border-themed bg-[var(--surface-secondary)] p-3 text-sm text-themed"
            >
              {rendered.handOffNote}
            </p>
          </div>
        ) : null}

        {rendered.latestRevisionNote ? (
          <div
            data-testid="viewer-revision-note"
            className="rounded-lg border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] px-3 py-2 text-xs text-[var(--color-warning)]"
          >
            <span className="font-semibold">Changes requested:</span>{" "}
            {rendered.latestRevisionNote}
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
            {rendered.providerTimes?.length ? "Requested: " : ""}{formatScheduled(rendered.scheduledAt)}
          </span>
          {editTime && (
            <span className="inline-flex items-center gap-1.5 text-mono-data nums text-themed-muted">
              <Clock className="h-3.5 w-3.5" aria-hidden="true" />
              {editTime}
            </span>
          )}
        </div>

        {/* Caption (read-only). */}
        <div>
          <SectionLabel>Caption</SectionLabel>
          <p className="whitespace-pre-wrap rounded-lg border border-themed bg-[var(--surface-secondary)] p-3 text-sm text-themed">
            {rendered.description?.trim() || "No caption."}
          </p>
        </div>

        <ProviderScheduleTimes times={(rendered.providerTimes ?? []).map(time => ({ time }))} />

        {/* Script (read-only). Moved here from the row per requirement A. */}
        <div>
          <SectionLabel>
            <span className="inline-flex items-center gap-1">
              <FileText className="h-3 w-3" />
              Script
            </span>
          </SectionLabel>
          <p className="whitespace-pre-wrap rounded-lg border border-themed bg-[var(--surface-secondary)] p-3 text-sm text-themed-muted">
            {rendered.script?.trim() || "No script yet."}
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
            <p className="rounded-lg border border-themed bg-[var(--surface-secondary)] p-3 text-xs text-themed-dim">
              No reference video linked.
            </p>
          )}
        </div>
      </div>
      ) : null}
    </SlideoutPanel>
  );
}
