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
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CalendarDays,
  ChevronRight,
  Clock,
  ExternalLink,
  FileText,
  Film,
  Inbox,
  Play,
  Send,
  Video as VideoIcon,
} from "lucide-react";
import { format, parseISO } from "date-fns";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
import { VideoThumbnail } from "@/components/posts/VideoThumbnail";
import {
  groupPosts,
  PHASE_PILL_STYLES,
  type CreativePhase,
  type PhaseGroup,
  type PlannerCampaign,
  type PlannerPost,
} from "@/lib/planner/grouping";
import {
  decodeSnapshot,
  safeExternalHref,
  truncateTitle,
  viewOnLabel,
} from "@/lib/planner/reference-video";
import type {
  PlannerViewerRole,
  ViewerEditorState,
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

const EDITOR_STATE_BADGE: Record<
  ViewerEditorState,
  { label: string; className: string }
> = {
  NOT_STARTED: {
    label: "Not started editing",
    className: "bg-slate-500/15 text-slate-600 dark:text-slate-300",
  },
  IN_PROGRESS: {
    label: "Editing",
    className: "bg-purple-500/15 text-purple-600 dark:text-purple-300",
  },
  DONE: {
    label: "Done",
    className: "bg-green-500/15 text-green-600 dark:text-green-300",
  },
};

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
        className="text-[11px] text-themed-dim"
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
      <span className="flex h-5 w-5 shrink-0 items-center justify-center overflow-hidden rounded bg-black/10 dark:bg-white/10">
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
      <span className="truncate text-[11px] text-themed-muted">{title}</span>
    </>
  );

  if (href) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={viewOnLabel(snapshot?.platform ?? null)}
        data-testid="viewer-reference"
        className="inline-flex max-w-[200px] items-center gap-1.5 rounded-md bg-black/5 px-1.5 py-0.5 transition-colors hover:bg-black/10 dark:bg-white/5 dark:hover:bg-white/10"
      >
        {body}
      </a>
    );
  }
  return (
    <span
      data-testid="viewer-reference"
      className="inline-flex max-w-[200px] items-center gap-1.5 rounded-md bg-black/5 px-1.5 py-0.5 dark:bg-white/5"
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
}

function ViewerRow({
  post,
  brandColor,
  viewerRole,
  pending,
  onStart,
  onFinish,
}: ViewerRowProps) {
  const videoUrl = safeExternalHref(post.video?.url ?? null);
  const editorState = post.editorState;
  const badge = EDITOR_STATE_BADGE[editorState] ?? EDITOR_STATE_BADGE.NOT_STARTED;

  return (
    <div
      role="row"
      data-testid="planner-viewer-row"
      className="flex flex-col gap-3 rounded-xl border border-themed bg-white p-3 dark:bg-white/[0.04] sm:flex-row sm:items-start"
      style={{ borderLeft: `3px solid ${brandColor}` }}
    >
      {/* Thumbnail — the creator's own uploaded video. */}
      <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-black/5 dark:bg-white/10">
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
          className="truncate text-sm font-medium text-themed"
          data-testid="viewer-caption"
        >
          {firstLine(post.description)}
        </p>

        {/* Meta line — schedule + reference, NO platforms/accounts. */}
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="inline-flex items-center gap-1 text-[11px] text-themed-dim">
            <CalendarDays className="h-3 w-3" />
            {formatScheduled(post.scheduledAt)}
          </span>
          <ReferenceChip post={post} />
        </div>

        {/* Script (read-only). */}
        {post.script && post.script.trim() ? (
          <p
            className="mt-2 whitespace-pre-wrap text-xs text-themed-muted line-clamp-3"
            data-testid="viewer-script"
          >
            <span className="inline-flex items-center gap-1 font-medium text-themed">
              <FileText className="h-3 w-3" />
              Script
            </span>{" "}
            {post.script}
          </p>
        ) : (
          <p
            className="mt-2 text-xs text-themed-dim"
            data-testid="viewer-script-empty"
          >
            No script yet.
          </p>
        )}

        {/* Editor-only action row: video link + Start/Finish. No posting. */}
        {viewerRole === "EDITOR" && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${badge.className}`}
            >
              {badge.label}
            </span>
            {videoUrl && (
              <a
                href={videoUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="viewer-video-link"
                className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--color-primary)] hover:underline"
              >
                <ExternalLink className="h-3 w-3" />
                Open video
              </a>
            )}
            {editorState === "NOT_STARTED" ? (
              <button
                type="button"
                onClick={() => onStart(post.id)}
                disabled={pending}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-2.5 py-1.5 text-xs font-medium text-white transition hover:opacity-90 disabled:opacity-60"
              >
                <Play className="h-3.5 w-3.5" />
                {pending ? "Starting…" : "Start editing"}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onFinish(post.id)}
                disabled={pending}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-2.5 py-1.5 text-xs font-medium text-white transition hover:opacity-90 disabled:opacity-60"
              >
                <Send className="h-3.5 w-3.5" />
                {pending ? "Sending…" : "Finish · Send to Feedback"}
              </button>
            )}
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
}

function PhaseSection({
  group,
  byId,
  viewerRole,
  pendingId,
  onStart,
  onFinish,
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
        className="group -mx-1 flex w-full items-center gap-2 rounded-lg px-1 py-2 transition-colors hover:bg-black/[0.02] dark:hover:bg-white/[0.02]"
      >
        <ChevronRight
          className={`h-4 w-4 text-themed-muted transition-transform ${expanded ? "rotate-90" : ""}`}
        />
        <span
          className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${pill.className}`}
        >
          {pill.label}
        </span>
        <span className="text-xs text-themed-dim">
          {group.totalPosts} {group.totalPosts === 1 ? "post" : "posts"}
        </span>
        <div className="ml-2 h-px flex-1 bg-black/5 dark:bg-white/5" />
      </button>

      {expanded && (
        <div className="space-y-4 py-2 pl-5">
          {group.brandGroups.map((brand) => (
            <div key={brand.key} className="space-y-2">
              <div className="flex items-center gap-2">
                <span
                  className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] font-medium text-themed-muted"
                  style={{ backgroundColor: `${brand.color}1A` }}
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: brand.color }}
                  />
                  {brand.label}
                </span>
                <span className="text-[10px] text-themed-dim">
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

  const finishEditing = useCallback(async (postId: string) => {
    setPendingId(postId);
    try {
      const res = await fetch(`/api/editor/videos/${postId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "FINISH" }),
      });
      if (!res.ok) return;
      // FINISH flips the creator's phase EDITING → FEEDBACK, so the row leaves
      // the editor planner's EDITING bucket.
      setData((prev) =>
        prev
          ? { ...prev, posts: prev.posts.filter((p) => p.id !== postId) }
          : prev,
      );
    } catch {
      /* leave the row in place so the editor can retry */
    } finally {
      setPendingId(null);
    }
  }, []);

  if (error) {
    return (
      <GlassCard className="text-center">
        <p className="text-sm text-[var(--color-danger)]">{error}</p>
      </GlassCard>
    );
  }

  if (!data) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  if (totalPosts === 0) {
    return (
      <GlassCard className="flex flex-col items-center gap-3 py-12 text-center">
        <Inbox className="h-8 w-8 text-themed-dim" />
        <div>
          <p className="text-base font-semibold text-themed">
            Nothing to show yet
          </p>
          <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
            {viewerRole === "EDITOR"
              ? "When a creator hands a video off for editing, it shows up here."
              : "Posts your creators are working on will appear here."}
          </p>
        </div>
      </GlassCard>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Clock className="h-4 w-4 text-themed-dim" aria-hidden />
        <span className="text-xs text-themed-dim">{totalPosts} posts</span>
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
        />
      ))}
    </div>
  );
}
