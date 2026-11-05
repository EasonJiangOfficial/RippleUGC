"use client";
import { TranslatedEditorNote } from "@/components/editor/TranslatedEditorNote";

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
  CalendarDays,
  ChevronRight,
  Clock,
  ExternalLink,
  Film,
  Inbox,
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
  UNCATEGORIZED_BRAND_LABEL,
  type CreativePhase,
  type PhaseGroup,
  type PlannerCampaign,
  type PlannerPost,
} from "@/lib/planner/grouping";
import { PHASE_PILL_STYLES } from "@/components/posts/phase-pill-styles";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import type { MessageKey, Translator } from "@/lib/i18n/catalogue";
// Owner, 2026-08-26: *"there should be a load limit on these like whats on the
// creator post planner"*. Same cap (ROW_LIMIT_PER_BRAND = 10), same slicing,
// same "Show all (N)" / "Show less" copy and the same per-(phase, brand)
// localStorage key as PostPlannerTable — IMPORTED, not re-implemented, so the
// two planners can never disagree about how many rows "collapsed" means.
import { sliceBrandPosts } from "@/lib/planner/brand-row-limit";
import {
  brandKey,
  isShowAll,
  phaseKey,
  readShowAllSet,
  readViewerCollapsedSet,
  toggleKey,
  toggleShowAll,
  writeShowAllSet,
  writeViewerCollapsedSet,
} from "@/lib/planner/collapse-state";
import {
  applyDealOrder,
  defaultDealKeys,
  moveDeal,
  moveDealByStep,
  readDealOrder,
  writeDealOrder,
} from "@/lib/planner/deal-order";
import { usePlannerStorageScope } from "@/lib/hooks/usePlannerStorageScope";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  dealAwareCollision,
  DealDragGhost,
  DealDropLine,
  dealDndId,
  DealGroupGrip,
  dropEdgeFor,
  parseDealDndId,
  useDealGroupDrag,
} from "@/components/posts/deal-group-dnd";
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

function firstLine(text: string | null, untitled: string): string {
  if (!text) return untitled;
  const trimmed = text.trim();
  if (!trimmed) return untitled;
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
/**
 * The phase word for the group header. `PHASE_PILL_STYLES` stays the authority
 * on which phases exist; a phase with no key here renders the label that file
 * already carries rather than nothing.
 */
const PHASE_LABEL_KEYS: Record<string, MessageKey<"workspace">> = {
  NOT_STARTED: "planner.phase.NOT_STARTED",
  FILMING: "planner.phase.FILMING",
  EDITING: "planner.phase.EDITING",
  FEEDBACK: "planner.phase.FEEDBACK",
  ERROR: "planner.phase.ERROR",
  POSTED: "planner.phase.POSTED",
};

function phaseLabelFor(
  phase: string,
  fallback: string,
  t: Translator<"workspace">,
): string {
  const key = PHASE_LABEL_KEYS[phase];
  return key ? t(key) : fallback;
}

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

/**
 * The one sentence an editor gets for a refused PATCH to
 * `/api/editor/videos/[id]`. 403 is the only status with a cause they can act
 * on — someone else holds the session — so it is the only one worth naming.
 * Module scope, and pure, so the `useCallback`s below can use it with no dep.
 */
function patchFailure(
  status: number,
  t: Translator<"workspace">,
): string {
  return status === 403
    ? t("planner.error.notYours")
    : t("planner.error.save", { status });
}

/** Compact row action. Primary = Klein fill; secondary = load-bearing outline. */
const ACTION_BASE =
  "inline-flex items-center gap-1.5 rounded-control px-2.5 py-1.5 text-body-sm font-medium transition-colors duration-state ease-state disabled:opacity-60";
const ACTION_PRIMARY = `${ACTION_BASE} border border-[var(--accent-fill-border)] bg-[var(--color-primary)] text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)]`;
const ACTION_SECONDARY = `${ACTION_BASE} border border-[var(--border-strong)] text-themed hover:bg-[var(--surface-hover)]`;

// ─── Read-only reference chip (reuses the creator planner's snapshot decode) ──

function ReferenceChip({ post }: { post: ViewerPlannerPost }) {
  const t = useEditorT("workspace");
  const snapshot = useMemo(
    () => decodeSnapshot(post.referenceVideoSnapshot),
    [post.referenceVideoSnapshot],
  );
  const isLinked = Boolean(post.referenceVideoType && post.referenceVideoId);
  if (!isLinked) {
    return (
      <span
        className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-dim"
        data-testid="viewer-reference-empty"
      >
        {t("planner.reference.none")}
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
      <span className="flex h-5 w-5 shrink-0 items-center justify-center overflow-hidden rounded-badge bg-[var(--surface-secondary)]">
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

  if (href) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={viewOnLabel(snapshot?.platform ?? null)}
        data-testid="viewer-reference"
        className="inline-flex max-w-[200px] items-center gap-1.5 rounded-badge bg-[var(--surface-secondary)] px-1.5 py-0.5 transition-colors hover:bg-[var(--surface-hover)]"
      >
        {body}
      </a>
    );
  }
  return (
    <span
      data-testid="viewer-reference"
      className="inline-flex max-w-[200px] items-center gap-1.5 rounded-badge bg-[var(--surface-secondary)] px-1.5 py-0.5"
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
  /** This row's last failed action, or null. See the board's `actionError`. */
  readonly actionError: string | null;
  readonly onStart: (postId: string) => void;
  readonly onDeliver: (postId: string, file: File) => void;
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
  actionError,
  onStart,
  onDeliver,
  onOpen,
}: ViewerRowProps) {
  const t = useEditorT("workspace");
  const deliverInputRef = useRef<HTMLInputElement | null>(null);
  const videoUrl = safeExternalHref(post.video?.url ?? null);
  const editorState = post.editorState;
  const editTime = formatEditTimeLabel(readTiming(post), t);

  return (
    <div
      role="button"
      tabIndex={0}
      data-testid="planner-viewer-row"
      aria-label={t("planner.openRow", {
        caption: firstLine(post.description, t("planner.untitled")),
      })}
      onClick={() => onOpen(post)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(post);
        }
      }}
      className="flex cursor-pointer flex-col gap-2.5 rounded-card border border-themed bg-[var(--surface)] p-2.5 text-left transition-colors hover:border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)] hover:bg-[var(--surface-hover)] sm:flex-row sm:items-start"
      style={{ borderLeft: `3px solid ${brandColor}` }}
    >
      {/* Thumbnail — the creator's own uploaded video. */}
      <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-control bg-[var(--surface-secondary)]">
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
          {firstLine(post.description, t("planner.untitled"))}
        </p>

        {/* Meta line — schedule + reference, NO platforms/accounts. Script is
            NOT shown on the row anymore (requirement A); it lives in the
            read-only detail opened by clicking the row. */}
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className="inline-flex items-center gap-1.5 text-mono-data nums text-themed-muted">
            <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
            {formatScheduled(post.scheduledAt)}
          </span>
          <span onClick={stop}>
            <ReferenceChip post={post} />
          </span>
          {editTime && (
            <span
              className="inline-flex items-center gap-1.5 text-mono-data nums text-themed-muted"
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
                {t("planner.openVideo")}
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
                {pending ? t("planner.starting") : t("planner.startEditing")}
              </button>
            )}
            {editorState === "IN_PROGRESS" && (
              <>
                {/* THE ONLY hand-off control. One press: pick the cut, it
                    uploads, and the SAME request that finishes the row carries
                    its id to the creator's post — so the phase flip EDITING →
                    FEEDBACK rides the delivery's own compare-and-set.

                    NO "Move to Feedback" BUTTON — owner, 2026-08-28: *"why is
                    there a move to feedback button if the editor submits the
                    video it should move to feedback automatically"*, *"there
                    shouldnt need to be a button for it"*. Sending the video IS
                    the hand-off; a second click was a step that could be
                    forgotten, stranding the post in EDITING.

                    The Drive/out-of-band case (a cut that never uploads here)
                    keeps its manual FINISH at /editor/jobs — see
                    `jobActionsFor` in components/editing/EditorJobsView.tsx,
                    which PATCHes the SAME route with no video id. */}
                <button
                  type="button"
                  onClick={(e) => {
                    stop(e);
                    deliverInputRef.current?.click();
                  }}
                  disabled={pending}
                  data-testid="viewer-deliver-edit"
                  className="inline-flex items-center gap-1.5 rounded-control bg-[var(--success-fill)] px-2.5 py-1.5 text-xs font-medium text-[var(--success-fill-label)] transition hover:opacity-90 disabled:opacity-60"
                >
                  <UploadCloud className="h-3.5 w-3.5" />
                  {pending ? t("planner.sending") : t("planner.deliver")}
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
              </>
            )}
            {/* Said on the row it belongs to, which is also where the retry
                is — the same choice `EditorJobsView` makes for this route. */}
            {actionError && (
              <span
                role="status"
                data-testid="viewer-action-error"
                className="w-full text-mono-data text-[var(--color-danger)]"
              >
                {actionError}
              </span>
            )}
          </div>
        )}

        {/* The creator's hand-off note, previewed; the drawer has it whole. */}
        {viewerRole === "EDITOR" && post.handOffNote?.trim() ? (
          // Padding on the box, the clamp on the text: a clamped element that
          // carries its own padding lets a third line show through it.
          <div className="mt-2 rounded-control border border-themed bg-[var(--surface-secondary)] px-3 py-2">
            <p
              data-testid="viewer-handoff-note-preview"
              className="line-clamp-2 break-words text-xs text-themed-muted"
            >
              <span className="font-semibold text-themed">{t("handOffNote.fromCreator")}:</span>{" "}
              {post.handOffNote}
            </p>
          </div>
        ) : null}

        {/* Non-Ultra durable revision note (owner directive 2026-07-10): the
            latest PostRevisionEvent note for this post, mirroring how the
            Ultra shared pool (EditorQueueView) surfaces EditTask.revisionNote.
            Only ever populated on the EDITOR planner projection (VA/creator
            boards leave it undefined — see lib/editor/planner.ts). */}
        {viewerRole === "EDITOR" && post.latestRevisionNote && (
          <div
            data-testid="viewer-revision-note"
            className="mt-2 rounded-control border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] px-3 py-2 text-xs text-[var(--color-warning)]"
          >
            <span className="font-semibold">Changes requested:</span>{" "}
            <TranslatedEditorNote source={{ kind: "post", id: post.id, field: "revision" }} original={post.latestRevisionNote} />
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
  /** The one row whose last action failed, and what to say on it. */
  readonly actionError: { postId: string; message: string } | null;
  readonly onStart: (postId: string) => void;
  readonly onDeliver: (postId: string, file: File) => void;
  readonly onOpen: (post: ViewerPlannerPost) => void;
  /** Set of `showAllKey(phase, brandKey)` the viewer has expanded. */
  readonly showAllSet: ReadonlySet<string>;
  readonly onToggleShowAll: (phase: CreativePhase, brandKey: string) => void;
  /** Persisted collapsed keys (`phase:X`, `brand:X:key`) — default open. */
  readonly collapsed: ReadonlySet<string>;
  readonly onToggleCollapsed: (key: string) => void;
  /** Deal drag in progress (`deal:<phase>:<key>`) and its current target. */
  readonly activeDealId: string | null;
  readonly dealOverId: string | null;
  readonly onDealMoveStep: (phase: string, brandKey: string, step: -1 | 1) => void;
}

function PhaseSection({
  group,
  byId,
  viewerRole,
  pendingId,
  actionError,
  onStart,
  onDeliver,
  onOpen,
  showAllSet,
  onToggleShowAll,
  collapsed,
  onToggleCollapsed,
  activeDealId,
  dealOverId,
  onDealMoveStep,
}: PhaseSectionProps) {
  const t = useEditorT("workspace");
  const expanded = !collapsed.has(phaseKey(group.phase as CreativePhase));
  const sectionKeys = group.brandGroups.map((b) => b.key);
  const pill = PHASE_PILL_STYLES[group.phase];
  // The phase word, if this locale has one. An unknown phase keeps the label
  // `PHASE_PILL_STYLES` already carries rather than rendering nothing.
  const phaseLabel = phaseLabelFor(group.phase, pill.label, t);

  return (
    <section aria-labelledby={`viewer-phase-${group.phase}`}>
      <button
        type="button"
        onClick={() => onToggleCollapsed(phaseKey(group.phase as CreativePhase))}
        aria-expanded={expanded}
        id={`viewer-phase-${group.phase}`}
        className="group -mx-1 flex w-full items-center gap-2 rounded-control px-1 py-2 transition-colors hover:bg-[var(--surface-hover)]"
      >
        <ChevronRight
          className={`h-4 w-4 text-themed-muted transition-transform duration-state ease-state ${expanded ? "rotate-90" : ""}`}
          aria-hidden="true"
        />
        <span
          className={`inline-flex items-center gap-1.5 text-micro ${
            PHASE_TONE[group.phase] ?? "text-themed-muted"
          }`}
        >
          <span className="h-[7px] w-[7px] shrink-0 bg-current" aria-hidden="true" />
          {phaseLabel}
        </span>
        <span className="text-micro nums text-themed-dim">
          {group.totalPosts === 1
            ? t("planner.count.one", { count: group.totalPosts })
            : t("planner.count.many", { count: group.totalPosts })}
        </span>
        <div className="ml-2 h-px flex-1 bg-[var(--surface-secondary)]" />
      </button>

      {expanded && (
        <div className="space-y-4 py-2 pl-5">
          {group.brandGroups.map((brand) => {
            const expandedBrand = isShowAll(
              group.phase as CreativePhase,
              brand.key,
              showAllSet,
            );
            const slice = sliceBrandPosts({
              posts: brand.posts,
              isShowAll: expandedBrand,
            });
            const id = dealDndId(group.phase, brand.key);
            const brandOpen = !collapsed.has(
              brandKey(group.phase as CreativePhase, brand.key),
            );
            const label =
              brand.label === UNCATEGORIZED_BRAND_LABEL
                ? t("planner.brand.uncategorized")
                : brand.label;
            return (
            <ViewerDealGroup
              key={brand.key}
              id={id}
              label={label}
              dropEdge={
                activeDealId && dealOverId === id
                  ? dropEdgeFor(
                      sectionKeys,
                      parseDealDndId(activeDealId)?.key ?? "",
                      brand.key,
                    )
                  : null
              }
              onMoveStep={(step) => onDealMoveStep(group.phase, brand.key, step)}
              header={
                <button
                  type="button"
                  onClick={() =>
                    onToggleCollapsed(
                      brandKey(group.phase as CreativePhase, brand.key),
                    )
                  }
                  aria-expanded={brandOpen}
                  className="-mx-1 flex items-center gap-2 rounded-control px-1 py-0.5 transition-colors hover:bg-[var(--surface-hover)]"
                >
                  <ChevronRight
                    className={`h-3.5 w-3.5 text-themed-dim transition-transform duration-state ease-state ${brandOpen ? "rotate-90" : ""}`}
                    aria-hidden="true"
                  />
                {/* The brand dot keeps its campaign colour — that is DATA, and
                    a dot is a circle, not an edge-scale step. The tinted plate
                    behind it is gone: depth is structural in V2.1. */}
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: brand.color }}
                    aria-hidden="true"
                  />
                  {label}
                </span>
                <span className="text-micro nums text-themed-dim">
                  {brand.posts.length}
                </span>
                </button>
              }
            >
              {brandOpen && (
              <>
              <div className="space-y-2">
                {slice.visible.map((p) => {
                  const full = byId.get(p.id);
                  if (!full) return null;
                  return (
                    <ViewerRow
                      key={p.id}
                      post={full}
                      brandColor={brand.color}
                      viewerRole={viewerRole}
                      pending={pendingId === p.id}
                      actionError={
                        actionError?.postId === p.id ? actionError.message : null
                      }
                      onStart={onStart}
                      onDeliver={onDeliver}
                      onOpen={onOpen}
                    />
                  );
                })}
              </div>
              {/* Same control the creator planner shows (PostPlannerTable
                  "FIX 3"): only when the brand holds more than the cap. */}
              {slice.showLink && (
                <button
                  type="button"
                  onClick={() =>
                    onToggleShowAll(group.phase as CreativePhase, brand.key)
                  }
                  aria-expanded={expandedBrand}
                  data-testid="viewer-show-all"
                  className="flex min-h-11 w-full items-center justify-center gap-1.5 rounded-control px-2.5 py-1.5 text-[12px] text-themed-dim transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--link)] sm:min-h-0"
                >
                  {expandedBrand
                    ? t("planner.showLess")
                    : t("planner.showAll", { count: slice.realCount })}
                </button>
              )}
              </>
              )}
            </ViewerDealGroup>
            );
          })}
        </div>
      )}
    </section>
  );
}

/**
 * One deal group: header drags (pointer) and its grip moves it with the arrow
 * keys. View-only — see components/posts/deal-group-dnd.tsx.
 */
function ViewerDealGroup({
  id,
  label,
  dropEdge,
  onMoveStep,
  header,
  children,
}: {
  readonly id: string;
  readonly label: string;
  readonly dropEdge: "before" | "after" | null;
  readonly onMoveStep: (step: -1 | 1) => void;
  readonly header: React.ReactNode;
  readonly children: React.ReactNode;
}) {
  const drag = useDealGroupDrag(id);
  return (
    <div
      ref={drag.groupRef}
      data-testid="viewer-deal-group"
      className={`relative space-y-2 ${drag.isDragging ? "opacity-40" : ""}`}
    >
      {dropEdge && <DealDropLine edge={dropEdge} />}
      <div
        ref={drag.headerRef}
        onPointerDown={drag.onPointerDown}
        className="group relative flex w-fit"
      >
        <DealGroupGrip label={label} onMoveStep={onMoveStep} />
        {header}
      </div>
      {children}
    </div>
  );
}

// ─── Board ───────────────────────────────────────────────────────────────────

export function PlannerViewerBoard({
  dataEndpoint,
  viewerRole,
}: PlannerViewerBoardProps) {
  const t = useEditorT("workspace");
  const [data, setData] = useState<ViewerPlanner | null>(null);
  const [error, setError] = useState<string | null>(null);
  /**
   * A FAILED ACTION, SAID ON THE ROW IT BELONGS TO — never on `error`.
   *
   * `error` is the LOAD error state, and the board replaces itself with a
   * single red line when it is set (see the early return below). Routing an
   * upload failure or a refused PATCH through it therefore deleted the whole
   * planner, and only a page reload brought it back — for a failure whose
   * retry is the button that just vanished.
   *
   * It also closes the silent half of the same wound: `startEditing` and
   * `finishEditing` used to `return` on `!res.ok`, so an editor whose delivery
   * was refused (403 "another editor owns this session" — a real, supported
   * two-editors-on-one-creator config) saw the spinner stop and nothing else,
   * and re-uploaded the whole cut forever. Same shape as
   * `components/editing/EditorJobsView.tsx`, which already renders this route's
   * refusals correctly.
   */
  const [actionError, setActionError] = useState<{
    postId: string;
    message: string;
  } | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [selected, setSelected] = useState<ViewerPlannerPost | null>(null);
  // Lazy init reads localStorage on mount only — same persistence the creator
  // planner uses, so a refresh does not silently re-collapse the viewer's list.
  // Per viewer (`u:<id>`), read once the session is known.
  const storageScope = usePlannerStorageScope();
  const [showAllSet, setShowAllSet] = useState<Set<string>>(() => new Set());
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [dealOrder, setDealOrder] = useState<string[]>([]);
  // Loader until the saved layout is read: no default-then-saved jump.
  const [layoutReady, setLayoutReady] = useState(false);
  const [activeDealId, setActiveDealId] = useState<string | null>(null);
  const [dealOverId, setDealOverId] = useState<string | null>(null);
  useEffect(() => {
    if (storageScope === null) return;
    setShowAllSet(readShowAllSet(storageScope));
    setCollapsed(readViewerCollapsedSet(storageScope));
    setDealOrder(readDealOrder(storageScope));
    setLayoutReady(true);
  }, [storageScope]);

  const handleToggleShowAll = useCallback(
    (phase: CreativePhase, groupKey: string) => {
      setShowAllSet((prev) => {
        const next = toggleShowAll(phase, groupKey, prev);
        if (storageScope) writeShowAllSet(next, storageScope);
        return next;
      });
    },
    [storageScope],
  );

  const handleToggleCollapsed = useCallback(
    (key: string) => {
      setCollapsed((prev) => {
        const next = toggleKey(prev, key);
        if (storageScope) writeViewerCollapsedSet(next, storageScope);
        return next;
      });
    },
    [storageScope],
  );

  // Pointer only: deal headers move with their grip's arrow keys instead.
  const dealSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
  );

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
        if (active)
          setError(e instanceof Error ? e.message : t("planner.error.load"));
      });
    return () => {
      active = false;
    };
  }, [dataEndpoint, t]);

  const byId = useMemo(() => {
    const map = new Map<string, ViewerPlannerPost>();
    for (const p of data?.posts ?? []) map.set(p.id, p);
    return map;
  }, [data]);

  const defaultGrouped: PhaseGroup[] = useMemo(() => {
    if (!data) return [];
    return groupPosts(
      data.posts as unknown as PlannerPost[],
      data.campaigns as unknown as PlannerCampaign[],
    );
  }, [data]);

  // The viewer's deal order, applied inside every phase.
  const grouped: PhaseGroup[] = useMemo(
    () =>
      defaultGrouped.map((g) => ({
        ...g,
        brandGroups: applyDealOrder(g.brandGroups, dealOrder),
      })),
    [defaultGrouped, dealOrder],
  );

  const allDealKeys = useMemo(() => defaultDealKeys(defaultGrouped), [defaultGrouped]);

  const dealKeysIn = useCallback(
    (phase: string) =>
      grouped.find((g) => g.phase === phase)?.brandGroups.map((b) => b.key) ?? [],
    [grouped],
  );

  const commitDealOrder = useCallback(
    (next: string[] | null) => {
      if (!next) return;
      setDealOrder(next);
      if (storageScope) writeDealOrder(next, storageScope);
    },
    [storageScope],
  );

  const handleDealMoveStep = useCallback(
    (phase: string, key: string, step: -1 | 1) =>
      commitDealOrder(
        moveDealByStep(dealOrder, allDealKeys, dealKeysIn(phase), key, step),
      ),
    [commitDealOrder, dealOrder, allDealKeys, dealKeysIn],
  );

  // A deal drop changes the local order only — no request, no post touched.
  const handleDealDragEnd = useCallback(
    (evt: DragEndEvent) => {
      setActiveDealId(null);
      setDealOverId(null);
      const a = parseDealDndId(evt.active.id);
      const o = parseDealDndId(evt.over?.id);
      if (!a || !o || a.section !== o.section) return;
      const edge = dropEdgeFor(dealKeysIn(a.section), a.key, o.key);
      if (!edge) return;
      commitDealOrder(moveDeal(dealOrder, allDealKeys, a.key, o.key, edge === "after"));
    },
    [dealKeysIn, commitDealOrder, dealOrder, allDealKeys],
  );

  const totalPosts = data?.posts.length ?? 0;

  // Editor edit sub-workflow — the ONLY write path in this read-mostly board.
  const startEditing = useCallback(async (postId: string) => {
    setPendingId(postId);
    setActionError(null);
    try {
      const res = await fetch(`/api/editor/videos/${postId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "START" }),
      });
      if (!res.ok) {
        setActionError({ postId, message: patchFailure(res.status, t) });
        return;
      }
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
      // Leave state unchanged — the badge/button stays actionable — but SAY
      // so, or the press reads as a no-op.
      setActionError({ postId, message: t("planner.error.network") });
    } finally {
      setPendingId(null);
    }
  }, [t]);

  /**
   * NO PAUSE CONTROL — owner, 2026-08-26: *"there should be no pause button
   * what does pause even mean"*. The affordance is gone from this board and
   * from /editor/jobs (`jobActionsFor`); the `EditBreak` model, the
   * PATCH `{ action: "PAUSE" | "RESUME" }` route and the net-time maths in
   * `lib/editor/breaks.ts` are DELIBERATELY LEFT: they carry `editNetMs` and
   * `editBreakCount` on rows that were paused before today, and the editor
   * dashboard's "avg edit" metric and edit-time distribution read them. With
   * no button no new break is ever opened, so `editNetMs` is simply gross
   * elapsed time from here on, and history keeps its meaning.
   *
   * A row left paused by the old UI is NOT stuck: FINISH closes any open break
   * under the same lock (see the FINISH branch of the route), and this board no
   * longer renders a paused row any differently from an in-progress one.
   */

  /**
   * FINISH, ALWAYS CARRYING the cut the editor just uploaded — there is no
   * other way to reach it from this board any more (the "Move to Feedback"
   * button is gone; see the row's action block).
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
  const finishEditing = useCallback(async (postId: string, deliveredVideoId: string) => {
    setPendingId(postId);
    setActionError(null);
    try {
      const res = await fetch(`/api/editor/videos/${postId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "FINISH", deliveredVideoId }),
      });
      if (!res.ok) {
        // ⛔ THE HAND-OFF THAT FAILED IN SILENCE. The bytes are already
        // uploaded by the time this runs, so a bare `return` left the editor
        // watching an unchanged row after a complete upload — with no reason
        // and nothing to do but upload it again.
        setActionError({ postId, message: patchFailure(res.status, t) });
        return;
      }
      // Use the authoritative row: the creator may have moved this card while
      // the editor worked. A successful no-op also must not invent a delivery.
      const updated = await res.json() as { creativePhase?: string; editorState?: string };
      setData((prev) =>
        prev
          ? {
              ...prev,
              posts: prev.posts.map((p) =>
                p.id === postId
                  ? { ...p,
                      editorState: updated.editorState === "DONE" || updated.editorState === "IN_PROGRESS" || updated.editorState === "NOT_STARTED" ? updated.editorState : p.editorState,
                      creativePhase: updated.creativePhase ?? p.creativePhase,
                    }
                  : p,
              ),
            }
          : prev,
      );
    } catch {
      // Leave the row in place so the editor can retry — and tell them why
      // they have to.
      setActionError({ postId, message: t("planner.error.network") });
    } finally {
      setPendingId(null);
    }
  }, [t]);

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
      setActionError(null);
      try {
        const { videoId } = await uploadVideoFile(file, {
          endpointBase:
            viewerRole === "EDITOR" ? EDITOR_VIDEO_UPLOAD_BASE : VIDEO_UPLOAD_BASE,
        });
        await finishEditing(postId, videoId);
      } catch (err) {
        if (!isUploadCancelled(err)) {
          // ⛔ NOT `setError`. That is the LOAD failure state, and setting it
          // replaced the entire board with one red line for a failed upload —
          // recoverable only by reloading the page.
          setActionError({
            postId,
            message:
              err instanceof Error ? err.message : "Couldn't upload that video.",
          });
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

  if (!data || !layoutReady) {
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
        title={t("planner.empty.title")}
        description={
          viewerRole === "EDITOR"
            ? t("planner.empty.editor")
            : t("planner.empty.staff")
        }
      />
    );
  }

  const activeDeal = parseDealDndId(activeDealId);
  const activeDealLabel = activeDeal
    ? grouped
        .find((g) => g.phase === activeDeal.section)
        ?.brandGroups.find((b) => b.key === activeDeal.key)?.label ?? ""
    : "";

  return (
    <DndContext
      sensors={dealSensors}
      collisionDetection={dealAwareCollision}
      onDragStart={(e) => setActiveDealId(String(e.active.id))}
      onDragOver={(e) => setDealOverId(e.over ? String(e.over.id) : null)}
      onDragEnd={handleDealDragEnd}
      onDragCancel={() => {
        setActiveDealId(null);
        setDealOverId(null);
      }}
    >
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Clock className="h-4 w-4 text-themed-dim" aria-hidden />
        <span className="text-[11px] font-semibold uppercase tracking-[0.14em] nums text-themed-muted">
          {t("planner.total", { count: totalPosts })}
        </span>
      </div>
      {grouped.map((group) => (
        <PhaseSection
          key={group.phase as CreativePhase}
          group={group}
          byId={byId}
          viewerRole={viewerRole}
          pendingId={pendingId}
          actionError={actionError}
          onStart={startEditing}
          onDeliver={deliverEdit}
          onOpen={setSelected}
          showAllSet={showAllSet}
          onToggleShowAll={handleToggleShowAll}
          collapsed={collapsed}
          onToggleCollapsed={handleToggleCollapsed}
          activeDealId={activeDealId}
          dealOverId={dealOverId}
          onDealMoveStep={handleDealMoveStep}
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
    <DragOverlay dropAnimation={null}>
      {activeDeal ? <DealDragGhost label={activeDealLabel} /> : null}
    </DragOverlay>
    </DndContext>
  );
}
