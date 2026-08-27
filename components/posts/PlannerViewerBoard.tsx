"use client";

/**
 * PlannerViewerBoard — the creator's post planner, RESTRICTED (read-mostly) for
 * org-side staff (editors + VAs). It is the viewer-mode branch of
 * PostPlannerTable (see PostPlannerTable's `viewerRole` prop): the SAME two-level
 * phase → brand grouping (`groupPosts`), the SAME phase pills, reference chip,
 * and thumbnail the creator planner uses — but READ-ONLY and money-safe.
 *
 * SHOWN, read-only:
 *   - the REFERENCE video (inspiration link)
 *   - the CAPTION (`description`)
 *   - the SCRIPT (personal notes)
 *   - the creator's own uploaded video (thumbnail; + an "Open video" link for
 *     editors, who download it to edit)
 *
 * HIDDEN (never rendered here, and stripped from the payload server-side):
 *   - hashtags / first comment
 *   - the connected SOCIAL ACCOUNTS attached to the post (no platform glyphs,
 *     no @handles, no tokens)
 *   - EVERY posting control — no post / submit / schedule / publish / phase
 *     picker / delete / add / drag. Editors keep ONE allowed action (their edit
 *     sub-workflow: Start → Finish), which advances the edit, not a publish.
 *
 * Data source: `dataEndpoint` (GET → { campaigns, posts }). The server route is
 * assignment-scoped + status-filtered + money-stripped; this component adds no
 * write path except the editor Start/Finish PATCH to /api/editor/videos/[id].
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  CalendarDays,
  ChevronRight,
  Clock,
  ExternalLink,
  Film,
  Inbox,
  Pause,
  Play,
  UploadCloud,
  Video as VideoIcon,
} from "lucide-react";
import { format, parseISO } from "date-fns";
import {
  uploadVideoFile,
  isUploadCancelled,
  EDITOR_VIDEO_UPLOAD_BASE,
  VIDEO_UPLOAD_BASE,
} from "@/lib/upload/video-upload";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { EmptyState } from "@/components/ui/EmptyState";
import { VideoThumbnail } from "@/components/posts/VideoThumbnail";
import {
  EditorStateTag,
  ReadOnlyPostDetail,
} from "@/components/posts/ReadOnlyPostDetail";
import { formatEditTimeLabel, readTiming } from "@/components/posts/viewerPostTiming";
import {
  groupPosts,
  type CreativePhase,
  type PhaseGroup,
  type PlannerCampaign,
  type PlannerPost,
} from "@/lib/planner/grouping";
import { PHASE_PILL_STYLES } from "@/components/posts/phase-pill-styles";
import {
  decodeSnapshot,
  safeExternalHref,
  truncateTitle,
  viewOnLabel,
} from "@/lib/planner/reference-video";
import type {
  PlannerViewerRole,
  ViewerPlanner,
  ViewerPlannerPost,
} from "@/lib/planner/viewer-post";

// ─── Props ────────────────────────────────────────────────────────────────

export interface PlannerViewerBoardProps {
  /** GET endpoint returning `{ campaigns, posts }` (ViewerPlanner). */
  readonly dataEndpoint: string;
  /** EDITOR gets the Start/Finish edit action + the raw-video link. */
  readonly viewerRole: Exclude<PlannerViewerRole, "CREATOR">;
}

// ─── Presentational helpers ─────────────────────────────────────────────────

function firstLine(text: string | null): string {
  if (!text) return "(untitled)";
  const trimmed = text.trim();
  if (!trimmed) return "(untitled)";
  const line = trimmed.split("\n")[0];
  return line.length > 90 ? `${line.slice(0, 90)}…` : line;
}

function formatScheduled(iso: string): string {
  try {
    return format(parseISO(iso), "MMM d, h:mm a");
  } catch {
    return iso;
  }
}

/**
 * Phase tone for the group header's typographic status. `PHASE_PILL_STYLES`
 * carries the LABEL, but its `className` is dead on arrival: Tailwind only
 * scans `app/**` and `components/**`, so every class literal declared in
 * `lib/` is purged from the build. The label is data and survives; the tone is
 * declared here, where the scanner can see it.
 */
const PHASE_TONE: Record<string, string> = {
  NOT_STARTED: "text-themed-dim",
  FILMING: "text-themed-muted",
  EDITING: "text-themed",
  FEEDBACK: "text-[var(--color-warning)]",
  ERROR: "text-[var(--color-danger)]",
  POSTED: "text-[var(--color-success)]",
};

// The editor-state vocabulary lives in ReadOnlyPostDetail (`EditorStateTag`),
// which this file already imports for the detail modal. The byte-identical
// copy that used to sit here is gone — one concept, one implementation.

/** Compact row action. Primary = Klein fill; secondary = load-bearing outline. */
const ACTION_BASE =
  "inline-flex items-center gap-1.5 px-2.5 py-1.5 text-body-sm font-medium transition-colors duration-state ease-state disabled:opacity-60";
const ACTION_PRIMARY = `${ACTION_BASE} border border-[var(--accent-fill-border)] bg-[var(--color-primary)] text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)]`;
const ACTION_SECONDARY = `${ACTION_BASE} border border-[var(--border-strong)] text-themed hover:bg-[var(--surface-hover)]`;

// ─── Read-only reference chip (reuses the creator planner's snapshot decode) ──

function ReferenceChip({ post }: { post: ViewerPlannerPost }) {
  const snapshot = useMemo(
    () => decodeSnapshot(post.referenceVideoSnapshot),
    [post.referenceVideoSnapshot],
  );
  const isLinked = Boolean(post.referenceVideoType && post.referenceVideoId);
  if (!isLinked) {
    return (
      <span
        className="font-mono text-micro uppercase text-themed-dim"
        data-testid="viewer-reference-empty"
      >
        No reference
      </span>
    );
  }

  const title = snapshot ? truncateTitle(snapshot.title, 28) : "Reference video";
  const thumb = snapshot?.thumbnailUrl ?? null;
  const href = snapshot
    ? safeExternalHref(snapshot.postUrl ?? snapshot.videoUrl ?? null)
    : null;

  const body = (
    <>
      <span className="flex h-5 w-5 shrink-0 items-center justify-center overflow-hidden rounded bg-[var(--surface-secondary)]">
        {thumb ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={thumb}
            alt=""
            loading="lazy"
            className="h-full w-full object-cover"
          />
        ) : (
          <VideoIcon className="h-2.5 w-2.5 text-themed-dim" />
        )}
      </span>
      <span className="truncate text-mono-data text-themed-muted">{title}</span>
    </>
  );

  // Spec § Components → Status, tag variant: 1px border, 2px radius (this sits
  // under the 24px height where radius-sm is legal), transparent fill.
  const chip =
    "inline-flex max-w-[200px] items-center gap-1.5 rounded-sm border border-[var(--hairline)] px-1.5 py-0.5";

  if (href) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={viewOnLabel(snapshot?.platform ?? null)}
        data-testid="viewer-reference"
        className="inline-flex max-w-[200px] items-center gap-1.5 rounded-md bg-[var(--surface-secondary)] px-1.5 py-0.5 transition-colors hover:bg-[var(--surface-hover)]"
      >
        {body}
      </a>
    );
  }
  return (
    <span
      data-testid="viewer-reference"
      className="inline-flex max-w-[200px] items-center gap-1.5 rounded-md bg-[var(--surface-secondary)] px-1.5 py-0.5"
    >
      {body}
    </span>
  );
}

// ─── One read-only row ───────────────────────────────────────────────────────

interface ViewerRowProps {
  readonly post: ViewerPlannerPost;
  readonly brandColor: string;
  readonly viewerRole: Exclude<PlannerViewerRole, "CREATOR">;
  readonly pending: boolean;
  readonly onStart: (postId: string) => void;
  readonly onFinish: (postId: string) => void;
  readonly onDeliver: (postId: string, file: File) => void;
  readonly onPause: (postId: string) => void;
  readonly onResume: (postId: string) => void;
  readonly onOpen: (post: ViewerPlannerPost) => void;
}

/** Stops a nested control's click from also opening the read-only detail. */
function stop(e: React.MouseEvent) {
  e.stopPropagation();
}

function ViewerRow({
  post,
  brandColor,
  viewerRole,
  pending,
  onStart,
  onFinish,
  onDeliver,
  onPause,
  onResume,
  onOpen,
}: ViewerRowProps) {
  const deliverInputRef = useRef<HTMLInputElement | null>(null);
  const videoUrl = safeExternalHref(post.video?.url ?? null);
  const editorState = post.editorState;
  const editTime = formatEditTimeLabel(readTiming(post));
  const isPaused = Boolean(post.openBreak);

  return (
    <div
      role="button"
      tabIndex={0}
      data-testid="planner-viewer-row"
      aria-label={`Open post details: ${firstLine(post.description)}`}
      onClick={() => onOpen(post)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(post);
        }
      }}
      className="flex cursor-pointer flex-col gap-2.5 rounded-md border border-themed bg-[var(--surface)] p-2.5 text-left transition-colors hover:border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)] hover:bg-[var(--surface-hover)] sm:flex-row sm:items-start"
      style={{ borderLeft: `3px solid ${brandColor}` }}
    >
      {/* Thumbnail — the creator's own uploaded video. */}
      <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[var(--surface-secondary)]">
        {post.video?.id ? (
          <VideoThumbnail
            videoId={post.video.id}
            preloadedUrl={post.video.thumbnailUrl ?? undefined}
          />
        ) : (
          <Film className="h-5 w-5 text-themed-dim" />
        )}
      </div>

      <div className="min-w-0 flex-1">
        {/* Caption (read-only). */}
        <p
          className="truncate text-body-sm font-medium text-themed"
          data-testid="viewer-caption"
        >
          {firstLine(post.description)}
        </p>

        {/* Meta line — schedule + reference, NO platforms/accounts. Script is
            NOT shown on the row anymore (requirement A); it lives in the
            read-only detail opened by clicking the row. */}
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className="inline-flex items-center gap-1.5 font-mono text-mono-data nums text-themed-muted">
            <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
            {formatScheduled(post.scheduledAt)}
          </span>
          <span onClick={stop}>
            <ReferenceChip post={post} />
          </span>
          {editTime && (
            <span
              className="inline-flex items-center gap-1.5 font-mono text-mono-data nums text-themed-muted"
              data-testid="viewer-edit-time"
            >
              <Clock className="h-3.5 w-3.5" aria-hidden="true" />
              {editTime}
            </span>
          )}
        </div>

        {/* Editor-only action row: video link + Start/Move. No posting. */}
        {viewerRole === "EDITOR" && (
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            <EditorStateTag state={editorState} />
            {videoUrl && (
              <a
                href={videoUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={stop}
                data-testid="viewer-video-link"
                className="inline-flex items-center gap-1.5 text-body-sm font-medium text-[var(--color-primary)] hover:underline"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                Open video
              </a>
            )}
            {editorState === "NOT_STARTED" && (
              <button
                type="button"
                onClick={(e) => {
                  stop(e);
                  onStart(post.id);
                }}
                disabled={pending}
                data-testid="viewer-start-editing"
                className={ACTION_PRIMARY}
              >
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                {pending ? "Starting…" : "Start editing"}
              </button>
            )}
            {editorState === "IN_PROGRESS" && (
              <>
                {isPaused && (
                  <span
                    className="inline-flex items-center rounded-full bg-[color-mix(in_srgb,var(--color-warning)_15%,transparent)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-warning)]"
                    data-testid="viewer-paused-chip"
                  >
                    <span
                      className="h-[7px] w-[7px] shrink-0 bg-current"
                      aria-hidden="true"
                    />
                    Paused
                  </span>
                )}
                {isPaused ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      stop(e);
                      onResume(post.id);
                    }}
                    disabled={pending}
                    data-testid="viewer-resume-editing"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-themed px-2.5 py-1.5 text-xs font-medium text-themed transition hover:bg-[var(--surface-hover)] disabled:opacity-60"
                  >
                    <Play className="h-3.5 w-3.5" aria-hidden="true" />
                    {pending ? "Resuming…" : "Resume editing"}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={(e) => {
                      stop(e);
                      onPause(post.id);
                    }}
                    disabled={pending}
                    data-testid="viewer-pause-editing"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-themed px-2.5 py-1.5 text-xs font-medium text-themed transition hover:bg-[var(--surface-hover)] disabled:opacity-60"
                  >
                    <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                    {pending ? "Pausing…" : "Pause editing"}
                  </button>
                )}
                {/* The delivery. One press: pick the cut, it uploads, and
                    the SAME request that finishes the row carries its id to
                    the creator's post. "Move to Feedback" stays for the case
                    where the file goes over some other way (Drive), which is
                    how every delivery worked before this. */}
                <button
                  type="button"
                  onClick={(e) => {
                    stop(e);
                    deliverInputRef.current?.click();
                  }}
                  disabled={pending}
                  data-testid="viewer-deliver-edit"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--success-fill)] px-2.5 py-1.5 text-xs font-medium text-[var(--success-fill-label)] transition hover:opacity-90 disabled:opacity-60"
                >
                  <UploadCloud className="h-3.5 w-3.5" />
                  {pending ? "Sending…" : "Send finished video"}
                </button>
                <input
                  ref={deliverInputRef}
                  type="file"
                  accept="video/*"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) onDeliver(post.id, f);
                  }}
                />
                <button
                  type="button"
                  onClick={(e) => {
                    stop(e);
                    onFinish(post.id);
                  }}
                  disabled={pending}
                  data-testid="viewer-move-feedback"
                  className={ACTION_PRIMARY}
                >
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  {pending ? "Moving…" : "Move to Feedback"}
                </button>
              </>
            )}
          </div>
        )}

        {/* Non-Ultra durable revision note (owner directive 2026-07-10): the
            latest PostRevisionEvent note for this post, mirroring how the
            Ultra shared pool (EditorQueueView) surfaces EditTask.revisionNote.
            Only ever populated on the EDITOR planner projection (VA/creator
            boards leave it undefined — see lib/editor/planner.ts). */}
        {viewerRole === "EDITOR" && post.latestRevisionNote && (
          <div
            data-testid="viewer-revision-note"
            className="mt-2 rounded-lg border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] px-3 py-2 text-xs text-[var(--color-warning)]"
          >
            <span className="font-semibold">Changes requested:</span>{" "}
            {post.latestRevisionNote}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Phase section (collapsible, no DnD) ─────────────────────────────────────

interface PhaseSectionProps {
  readonly group: PhaseGroup;
  readonly byId: ReadonlyMap<string, ViewerPlannerPost>;
  readonly viewerRole: Exclude<PlannerViewerRole, "CREATOR">;
  readonly pendingId: string | null;
  readonly onStart: (postId: string) => void;
  readonly onFinish: (postId: string) => void;
  readonly onDeliver: (postId: string, file: File) => void;
  readonly onPause: (postId: string) => void;
  readonly onResume: (postId: string) => void;
  readonly onOpen: (post: ViewerPlannerPost) => void;
}

function PhaseSection({
  group,
  byId,
  viewerRole,
  pendingId,
  onStart,
  onFinish,
  onDeliver,
  onPause,
  onResume,
  onOpen,
}: PhaseSectionProps) {
  const [expanded, setExpanded] = useState(true);
  const pill = PHASE_PILL_STYLES[group.phase];

  return (
    <section aria-labelledby={`viewer-phase-${group.phase}`}>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        id={`viewer-phase-${group.phase}`}
        className="group -mx-1 flex w-full items-center gap-2 rounded-lg px-1 py-2 transition-colors hover:bg-[var(--surface-hover)]"
      >
        <ChevronRight
          className={`h-4 w-4 text-themed-muted transition-transform duration-state ease-state ${expanded ? "rotate-90" : ""}`}
          aria-hidden="true"
        />
        <span
          className={`inline-flex items-center gap-1.5 font-mono text-micro uppercase ${
            PHASE_TONE[group.phase] ?? "text-themed-muted"
          }`}
        >
          <span className="h-[7px] w-[7px] shrink-0 bg-current" aria-hidden="true" />
          {pill.label}
        </span>
        <span className="font-mono text-micro nums uppercase text-themed-dim">
          {group.totalPosts} {group.totalPosts === 1 ? "post" : "posts"}
        </span>
        <div className="ml-2 h-px flex-1 bg-[var(--surface-secondary)]" />
      </button>

      {expanded && (
        <div className="space-y-4 py-2 pl-5">
          {group.brandGroups.map((brand) => (
            <div key={brand.key} className="space-y-2">
              <div className="flex items-center gap-2">
                {/* The brand dot keeps its campaign colour — that is DATA, and
                    a dot is a circle, not an edge-scale step. The tinted plate
                    behind it is gone: depth is structural in V2.1. */}
                <span className="inline-flex items-center gap-1.5 font-mono text-micro uppercase text-themed-muted">
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: brand.color }}
                    aria-hidden="true"
                  />
                  {brand.label}
                </span>
                <span className="font-mono text-micro nums text-themed-dim">
                  {brand.posts.length}
                </span>
              </div>
              <div className="space-y-2">
                {brand.posts.map((p) => {
                  const full = byId.get(p.id);
                  if (!full) return null;
                  return (
                    <ViewerRow
                      key={p.id}
                      post={full}
                      brandColor={brand.color}
                      viewerRole={viewerRole}
                      pending={pendingId === p.id}
                      onStart={onStart}
                      onFinish={onFinish}
                      onDeliver={onDeliver}
                      onPause={onPause}
                      onResume={onResume}
                      onOpen={onOpen}
                    />
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// ─── Board ───────────────────────────────────────────────────────────────────

export function PlannerViewerBoard({
  dataEndpoint,
  viewerRole,
}: PlannerViewerBoardProps) {
  const [data, setData] = useState<ViewerPlanner | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [selected, setSelected] = useState<ViewerPlannerPost | null>(null);

  useEffect(() => {
    let active = true;
    setData(null);
    setError(null);
    fetch(dataEndpoint)
      .then(async (res) => {
        if (!res.ok) throw new Error(`Failed to load (${res.status})`);
        return (await res.json()) as ViewerPlanner;
      })
      .then((payload) => {
        if (active) {
          setData({
            campaigns: payload.campaigns ?? [],
            posts: payload.posts ?? [],
          });
        }
      })
      .catch((e) => {
        if (active) setError(e instanceof Error ? e.message : "Failed to load");
      });
    return () => {
      active = false;
    };
  }, [dataEndpoint]);

  const byId = useMemo(() => {
    const map = new Map<string, ViewerPlannerPost>();
    for (const p of data?.posts ?? []) map.set(p.id, p);
    return map;
  }, [data]);

  const grouped: PhaseGroup[] = useMemo(() => {
    if (!data) return [];
    return groupPosts(
      data.posts as unknown as PlannerPost[],
      data.campaigns as unknown as PlannerCampaign[],
    );
  }, [data]);

  const totalPosts = data?.posts.length ?? 0;

  // Editor edit sub-workflow — the ONLY write path in this read-mostly board.
  const startEditing = useCallback(async (postId: string) => {
    setPendingId(postId);
    try {
      const res = await fetch(`/api/editor/videos/${postId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "START" }),
      });
      if (!res.ok) return;
      setData((prev) =>
        prev
          ? {
              ...prev,
              posts: prev.posts.map((p) =>
                p.id === postId ? { ...p, editorState: "IN_PROGRESS" } : p,
              ),
            }
          : prev,
      );
    } catch {
      /* leave state unchanged — the badge/button stays actionable */
    } finally {
      setPendingId(null);
    }
  }, []);

  // Pause / Resume — open/close a durable EditBreak (req D). A paused post STAYS
  // IN_PROGRESS in the EDITING section; only its open break flips the affordance.
  // The board tracks the open break locally (the PATCH response is authoritative
  // server-side) so the row re-renders Pause <-> Resume without a full reload.
  const pauseEditing = useCallback(async (postId: string) => {
    setPendingId(postId);
    try {
      const res = await fetch(`/api/editor/videos/${postId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "PAUSE" }),
      });
      if (!res.ok) return;
      setData((prev) =>
        prev
          ? {
              ...prev,
              posts: prev.posts.map((p) =>
                p.id === postId
                  ? {
                      ...p,
                      openBreak: {
                        id: `local-${postId}`,
                        startedAt: new Date().toISOString(),
                      },
                    }
                  : p,
              ),
            }
          : prev,
      );
    } catch {
      /* leave state unchanged — the editor can retry */
    } finally {
      setPendingId(null);
    }
  }, []);

  const resumeEditing = useCallback(async (postId: string) => {
    setPendingId(postId);
    try {
      const res = await fetch(`/api/editor/videos/${postId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "RESUME" }),
      });
      if (!res.ok) return;
      setData((prev) =>
        prev
          ? {
              ...prev,
              posts: prev.posts.map((p) =>
                p.id === postId ? { ...p, openBreak: null } : p,
              ),
            }
          : prev,
      );
    } catch {
      /* leave state unchanged — the editor can retry */
    } finally {
      setPendingId(null);
    }
  }, []);

  /**
   * FINISH, optionally CARRYING the cut the editor just uploaded.
   *
   * Owner, 2026-08-18: *"when the editor gets done and attaches it on their
   * end it should show up on the creator's end"*. The file rides the same
   * request as the state flip so a delivered cut and a finished row can never
   * disagree — there is no window where one landed and the other did not.
   *
   * It is written to `ScheduledPost.editedVideoId`, never `videoId`: see the
   * route and the schema comment. The creator presses "Use this video" to make
   * it the one that publishes.
   */
  const finishEditing = useCallback(async (postId: string, deliveredVideoId?: string) => {
    setPendingId(postId);
    try {
      const res = await fetch(`/api/editor/videos/${postId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          deliveredVideoId
            ? { action: "FINISH", deliveredVideoId }
            : { action: "FINISH" },
        ),
      });
      if (!res.ok) return;
      // FINISH flips the creator's phase EDITING → FEEDBACK. The board now shows
      // BOTH sections (requirement C), so the row MOVES from the EDITING section
      // into the FEEDBACK section (requirement E — same transition as the button)
      // rather than disappearing. Re-group happens automatically off the updated
      // creativePhase/editorState.
      setData((prev) =>
        prev
          ? {
              ...prev,
              posts: prev.posts.map((p) =>
                p.id === postId
                  ? { ...p, editorState: "DONE", creativePhase: "FEEDBACK" }
                  : p,
              ),
            }
          : prev,
      );
    } catch {
      /* leave the row in place so the editor can retry */
    } finally {
      setPendingId(null);
    }
  }, []);

  /**
   * Upload the finished cut, then FINISH the row carrying its id.
   *
   * ENDPOINT BASE, NOT COSMETIC. middleware.ts confines an EDITOR session to
   * /editor + /api/editor, and /api/videos/multipart/* is not exempt for them
   * at all, so this upload used to 403 for every editor without the
   * `isCreatorEnabled` dual-account flag — and 403 for ALL of them on any cut
   * over the 16 MiB multipart threshold. The delivery simply could not be made.
   * /api/editor/videos serves the identical handlers behind `requireEditor()`.
   */
  const deliverEdit = useCallback(
    async (postId: string, file: File) => {
      setPendingId(postId);
      try {
        const { videoId } = await uploadVideoFile(file, {
          endpointBase:
            viewerRole === "EDITOR" ? EDITOR_VIDEO_UPLOAD_BASE : VIDEO_UPLOAD_BASE,
        });
        await finishEditing(postId, videoId);
      } catch (err) {
        if (!isUploadCancelled(err)) {
          setError(
            err instanceof Error ? err.message : "Couldn't upload that video.",
          );
        }
        setPendingId(null);
      }
    },
    [finishEditing, viewerRole],
  );

  if (error) {
    return (
      <div className="surface-card p-5 text-center">
        <p className="text-body-sm text-[var(--color-danger)]">{error}</p>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="relative flex min-h-[40vh] items-center justify-center">
        <RippleLoader variant="drop" className="absolute" />
      </div>
    );
  }

  if (totalPosts === 0) {
    // The board's empty state IS the whole page here, so it earns the one
    // display surface the spec allows per view (§ Components → Empty states).
    return (
      <EmptyState
        icon={Inbox}
        title="Nothing to show yet"
        description={
          viewerRole === "EDITOR"
            ? "When a creator hands a video off for editing, it shows up here."
            : "Posts your creators are working on will appear here."
        }
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Clock className="h-4 w-4 text-themed-dim" aria-hidden />
        <span className="font-mono text-micro nums uppercase text-themed-muted">
          {totalPosts} posts
        </span>
      </div>
      {grouped.map((group) => (
        <PhaseSection
          key={group.phase as CreativePhase}
          group={group}
          byId={byId}
          viewerRole={viewerRole}
          pendingId={pendingId}
          onStart={startEditing}
          onFinish={finishEditing}
          onDeliver={deliverEdit}
          onPause={pauseEditing}
          onResume={resumeEditing}
          onOpen={setSelected}
        />
      ))}

      {/* Read-only detail (requirement B) — reuse of the money-free viewer. */}
      <ReadOnlyPostDetail
        post={selected}
        open={selected !== null}
        onClose={() => setSelected(null)}
        // EDITORS only. The endpoint fences on `requireEditor().creatorUserIds`
        // and is the authority; this just avoids asking for a 403 on the leader
        // surfaces, which are not editors of anybody.
        assetsEndpoint={
          viewerRole === "EDITOR"
            ? (postId) => `/api/editor/posts/${encodeURIComponent(postId)}/edit-assets`
            : undefined
        }
      />
    </div>
  );
}
