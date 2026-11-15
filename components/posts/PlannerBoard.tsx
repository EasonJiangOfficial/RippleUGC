"use client";

/**
 * PlannerBoard — the planner's kanban view: one column per creative phase, one
 * card per post. Owner, 2026-11-14: *"Add a board view into the planner."*
 *
 * Data is the same pair the list and calendar read (`GET /api/posts` +
 * `GET /api/campaigns`, joined by `campaignId`). A phase change, by drag or by
 * the card's "Move to…" picker, is the same `PATCH /api/posts/<id>
 * {creativePhase}` the list's StatusPicker sends, through the same optimistic
 * helpers (`lib/planner/creative-phase-picker.ts`), so the views cannot drift.
 *
 * Keyboard: dnd-kit's KeyboardSensor is deliberately NOT wired. It claims
 * Enter and Space to pick a card up, and Enter on a card opens it. The
 * non-pointer path to change a phase is the StatusPicker on every card.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { AlertTriangle, ArrowRightLeft, Image as ImageIcon } from "lucide-react";
import { useImpersonation } from "@/components/ImpersonationBanner";
import { DealTag, type DealTagCampaign } from "@/components/posts/DealTag";
import { StatusPicker } from "@/components/posts/StatusPicker";
import { VideoThumbnail } from "@/components/posts/VideoThumbnail";
import { PHASE_BAR_FILL, PHASE_PILL_STYLES } from "@/components/posts/phase-pill-styles";
import {
  FacebookIcon,
  InstagramIcon,
  SnapchatIcon,
  TikTokIcon,
  YouTubeIcon,
} from "@/components/ui/PlatformIcon";
import {
  PHASE_ORDER,
  coerceCreativePhase,
  type CreativePhase,
} from "@/lib/planner/creative-phase";
import {
  applyOptimisticPhase,
  mergeWithPending,
  rollbackPhase,
  toastMessageForError,
} from "@/lib/planner/creative-phase-picker";
import { deriveSlideoutArgs, platformsForPost, type PlannerPost } from "@/lib/planner/grouping";
import { derivePostTitle } from "@/lib/planner/post-title";
import { PLANNER_REFRESH_EVENT, notifyPlannerPhaseChanged } from "@/lib/planner/refresh";
import { PLANNER_HIDDEN_HEADER, PLANNER_ROW_CAP } from "@/lib/planner/window";
import { useToast } from "@/lib/toast-context";
import {
  MOUSE_ACTIVATION,
  TOUCH_ACTIVATION,
  dropAnimationFor,
  liftClass,
  usePrefersReducedMotion,
} from "@/lib/planner/drag-motion";

export interface PlannerBoardProps {
  /** Bumped by the page after a slide-out save: refetch and merge, never remount-clear. */
  readonly refreshKey?: number;
  /** From the page's status strip: scroll this column into view and highlight it briefly. */
  readonly focusPhase?: CreativePhase | null;
  /** Same semantics as PostPlannerTable's onRowClick: open the post in the planner slide-out. */
  readonly onCardClick: (campaignId: string, date: string, postId: string) => void;
}

interface BoardPost {
  readonly id: string;
  readonly status: string;
  readonly creativePhase?: string | null;
  readonly campaignId: string | null;
  readonly scheduledAt: string;
  readonly description: string | null;
  readonly video?: { id: string; filename: string; thumbnailUrl: string | null } | null;
  readonly referenceVideoSnapshot?: unknown;
  readonly targets?: ReadonlyArray<{
    connectedAccount?: { platform?: string | null; username?: string | null } | null;
  }>;
}

const STATUS_HINT: Readonly<Record<string, { label: string; className: string }>> = {
  PENDING_APPROVAL: { label: "Needs approval", className: "text-[var(--color-warning)]" },
  FAILED: { label: "Failed", className: "text-[var(--color-danger)]" },
  PUBLISHED: { label: "Live", className: "text-[var(--color-success)]" },
};

const PLATFORM_GLYPH: Readonly<Record<string, React.ComponentType<{ className?: string }>>> = {
  tiktok: TikTokIcon,
  instagram: InstagramIcon,
  facebook: FacebookIcon,
  youtube: YouTubeIcon,
  snapchat: SnapchatIcon,
};

const COLUMN_ID = (phase: CreativePhase) => `board-col-${phase}`;
const FOCUS_HIGHLIGHT_MS = 1400;

const scheduledFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function formatScheduled(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : scheduledFormat.format(d);
}

function localToday(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Posts bucketed by phase, each column in `scheduledAt` ascending (id breaks ties). */
function bucketByPhase(posts: ReadonlyArray<BoardPost>): Record<CreativePhase, BoardPost[]> {
  const out = Object.fromEntries(PHASE_ORDER.map((p) => [p, [] as BoardPost[]])) as Record<
    CreativePhase,
    BoardPost[]
  >;
  for (const post of posts) out[coerceCreativePhase(post.creativePhase)].push(post);
  for (const phase of PHASE_ORDER) {
    out[phase].sort(
      (a, b) =>
        new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime() ||
        a.id.localeCompare(b.id),
    );
  }
  return out;
}

export function PlannerBoard({ refreshKey, focusPhase, onCardClick }: PlannerBoardProps) {
  const toast = useToast();
  // View-as is read-only: the server 403s every write, so no control offers one.
  const { readOnly } = useImpersonation();
  const [posts, setPosts] = useState<BoardPost[] | null>(null);
  const [campaigns, setCampaigns] = useState<ReadonlyArray<DealTagCampaign>>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [hiddenCount, setHiddenCount] = useState(0);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [highlighted, setHighlighted] = useState<CreativePhase | null>(null);
  // Same race guards as the table: a fetch issued before a PATCH must not
  // clobber the optimistic phase, so a mutation bumps the sequence and the
  // pending map makes the local phase win in the merge.
  const fetchSeq = useRef(0);
  const pending = useRef<Map<string, CreativePhase>>(new Map());
  // The newest move per post. Two quick moves of one card: the first move's
  // settle must not clear the second's pending entry or roll it back.
  const moveSeq = useRef(0);
  const latestMove = useRef<Map<string, number>>(new Map());
  const columnRefs = useRef<Partial<Record<CreativePhase, HTMLElement | null>>>({});

  const load = useCallback(async () => {
    const mySeq = ++fetchSeq.current;
    try {
      const [campaignsRes, postsRes] = await Promise.all([
        fetch("/api/campaigns"),
        fetch("/api/posts"),
      ]);
      if (!campaignsRes.ok || !postsRes.ok) throw new Error("load failed");
      const campaignsData = (await campaignsRes.json()) as DealTagCampaign[];
      const postsData = (await postsRes.json()) as BoardPost[];
      if (mySeq !== fetchSeq.current) return;
      const hidden = Number(postsRes.headers?.get(PLANNER_HIDDEN_HEADER) ?? 0);
      setHiddenCount(Number.isFinite(hidden) && hidden > 0 ? hidden : 0);
      setCampaigns(campaignsData);
      setPosts((prev) => mergeWithPending(postsData, prev ?? [], pending.current));
      setLoadFailed(false);
    } catch {
      // Never wipe cards already on screen: a blip mid-session leaves the
      // board usable and the next refetch recovers.
      if (mySeq === fetchSeq.current) setLoadFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  // With a `refreshKey` the page already turns the refresh event into a key
  // bump; listening as well would fetch twice per event.
  const listensForRefresh = refreshKey === undefined;
  useEffect(() => {
    const onRefresh = () => void load();
    if (listensForRefresh) window.addEventListener(PLANNER_REFRESH_EVENT, onRefresh);
    window.addEventListener("focus", onRefresh);
    return () => {
      window.removeEventListener(PLANNER_REFRESH_EVENT, onRefresh);
      window.removeEventListener("focus", onRefresh);
    };
  }, [load, listensForRefresh]);

  useEffect(() => {
    if (!focusPhase) return;
    columnRefs.current[focusPhase]?.scrollIntoView?.({
      behavior: "smooth",
      block: "nearest",
      inline: "start",
    });
    setHighlighted(focusPhase);
    const t = window.setTimeout(() => setHighlighted(null), FOCUS_HIGHLIGHT_MS);
    return () => window.clearTimeout(t);
  }, [focusPhase]);

  const changePhase = useCallback(
    async (postId: string, next: CreativePhase) => {
      if (!posts || readOnly) return;
      const { posts: optimistic, previousPhase } = applyOptimisticPhase(posts, postId, next);
      if (previousPhase === null) return;
      const myMove = ++moveSeq.current;
      latestMove.current.set(postId, myMove);
      const isLatest = () => latestMove.current.get(postId) === myMove;
      pending.current.set(postId, previousPhase);
      setPosts(optimistic);
      fetchSeq.current += 1;
      try {
        const res = await fetch(`/api/posts/${postId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ creativePhase: next }),
        });
        if (!res.ok) {
          const body: unknown = await res.json().catch(() => null);
          if (isLatest()) setPosts((prev) => (prev ? rollbackPhase(prev, postId, previousPhase) : prev));
          toast.error(toastMessageForError(body));
        } else {
          notifyPlannerPhaseChanged();
        }
      } catch (err) {
        if (isLatest()) setPosts((prev) => (prev ? rollbackPhase(prev, postId, previousPhase) : prev));
        toast.error(err instanceof Error ? err.message : "Network error changing phase");
      } finally {
        if (isLatest()) {
          latestMove.current.delete(postId);
          pending.current.delete(postId);
        }
        // Bump again on completion, as the table does: a fetch that was in
        // flight DURING the PATCH carries the old phase and must be dropped.
        fetchSeq.current += 1;
      }
    },
    [posts, readOnly, toast],
  );

  // The same lift / settle as the Calendar (lib/planner/drag-motion.ts).
  const reducedMotion = usePrefersReducedMotion();
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: MOUSE_ACTIVATION }),
    // A press-and-hold, so a swipe on a phone still scrolls the board.
    useSensor(TouchSensor, { activationConstraint: TOUCH_ACTIVATION }),
  );

  const onDragStart = useCallback((e: DragStartEvent) => setActiveId(String(e.active.id)), []);
  const onDragEnd = useCallback(
    (e: DragEndEvent) => {
      setActiveId(null);
      const phase = e.over?.data.current?.phase as CreativePhase | undefined;
      if (phase) void changePhase(String(e.active.id), phase);
    },
    [changePhase],
  );

  const campaignById = useMemo(() => new Map(campaigns.map((c) => [c.id, c])), [campaigns]);
  const columns = useMemo(() => (posts ? bucketByPhase(posts) : null), [posts]);
  const openCard = useCallback(
    (post: BoardPost) => {
      const args = deriveSlideoutArgs(post as unknown as PlannerPost, localToday());
      onCardClick(args.campaignId, args.date, args.postId);
    },
    [onCardClick],
  );

  if (!columns) {
    if (loadFailed) {
      return (
        <div
          data-testid="planner-board-error"
          className="flex flex-col items-center gap-3 rounded-lg border border-themed px-4 py-10 text-center"
        >
          <AlertTriangle aria-hidden className="h-5 w-5 text-[var(--color-warning)]" />
          <div>
            <p className="text-sm font-medium text-themed">Couldn&apos;t load the board</p>
            <p className="mt-1 text-xs text-themed-muted">
              Your posts are safe. This is a loading problem, not an empty planner.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            className="glass-button-primary px-3 py-2 text-body-sm font-medium"
          >
            Retry
          </button>
        </div>
      );
    }
    return <BoardSkeleton />;
  }

  const activePost = activeId ? posts?.find((p) => p.id === activeId) : undefined;

  return (
    <div className="min-w-0 max-w-full" data-testid="planner-board">
      {hiddenCount > 0 && (
        <p className="mb-2 text-xs text-themed-muted" data-testid="planner-board-hidden">
          Showing the newest {PLANNER_ROW_CAP} posts.
        </p>
      )}
      <DndContext
        sensors={sensors}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onDragCancel={() => setActiveId(null)}
      >
        {/* `relative` makes this scroller the containing block of every
            absolutely positioned piece inside the cards (sr-only labels and
            the like). Without it their containing block was the app shell's
            `relative` <main>, so they escaped this box's clipping and made
            the WHOLE PAGE scroll sideways: measured 292px at 1440 and
            1062px at 390 on /posts/create?view=board. */}
        <div className="relative max-w-full snap-x snap-mandatory overflow-x-auto overscroll-x-contain pb-2 md:snap-none">
          <div className="flex w-max gap-3">
            {PHASE_ORDER.map((phase) => (
              <BoardColumn
                key={phase}
                phase={phase}
                posts={columns[phase]}
                highlighted={highlighted === phase}
                columnRef={(el) => {
                  columnRefs.current[phase] = el;
                }}
              >
                {columns[phase].map((post) => (
                  <BoardCard
                    key={post.id}
                    post={post}
                    campaign={post.campaignId ? (campaignById.get(post.campaignId) ?? null) : null}
                    phase={phase}
                    onOpen={openCard}
                    onPhaseChange={changePhase}
                    readOnly={readOnly}
                  />
                ))}
              </BoardColumn>
            ))}
          </div>
        </div>
        {/* An accepted drop has already moved the card (optimistic), so the
            overlay settles into its new column; a drop on nothing returns home. */}
        <DragOverlay dropAnimation={dropAnimationFor(reducedMotion)}>
          {activePost ? (
            <CardBody
              post={activePost}
              campaign={
                activePost.campaignId ? (campaignById.get(activePost.campaignId) ?? null) : null
              }
              className={`w-[272px] ${liftClass(reducedMotion)}`}
            />
          ) : null}
        </DragOverlay>
      </DndContext>
    </div>
  );
}

function BoardColumn({
  phase,
  posts,
  highlighted,
  columnRef,
  children,
}: {
  readonly phase: CreativePhase;
  readonly posts: ReadonlyArray<BoardPost>;
  readonly highlighted: boolean;
  readonly columnRef: (el: HTMLElement | null) => void;
  readonly children: React.ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: COLUMN_ID(phase), data: { phase } });
  const label = PHASE_PILL_STYLES[phase].label;
  const headingId = `${COLUMN_ID(phase)}-label`;
  return (
    <section
      ref={(el) => {
        setNodeRef(el);
        columnRef(el);
      }}
      aria-labelledby={headingId}
      data-testid={`board-column-${phase}`}
      className={`flex w-[272px] shrink-0 snap-start flex-col rounded-lg p-1.5 transition-colors duration-150 ${
        isOver
          ? "bg-[var(--sel)]"
          : highlighted
            ? "bg-[var(--surface-hover)]"
            : "bg-transparent"
      }`}
    >
      <header className="px-px pb-2">
        <div
          aria-hidden
          className="h-[3px] rounded-full"
          style={{ background: PHASE_BAR_FILL[phase] }}
        />
        <div className="mt-2 flex items-baseline justify-between gap-2 px-1">
          <h3 id={headingId} className="truncate text-xs font-semibold text-themed">
            {label}
          </h3>
          <span
            className="nums text-xs text-themed-muted"
            data-testid={`board-count-${phase}`}
            aria-label={`${posts.length} ${posts.length === 1 ? "video" : "videos"}`}
          >
            {posts.length}
          </span>
        </div>
      </header>
      <div className="flex max-h-[min(70vh,720px)] min-h-24 flex-col gap-1.5 overflow-y-auto px-px pb-px">
        {posts.length === 0 ? (
          <div
            className={`flex h-24 items-center justify-center rounded-md border border-dashed text-xs text-themed-dim ${
              isOver ? "border-[var(--focus)]" : "border-themed"
            }`}
          >
            No videos
          </div>
        ) : (
          children
        )}
      </div>
    </section>
  );
}

function BoardCard({
  post,
  campaign,
  phase,
  onOpen,
  onPhaseChange,
  readOnly,
}: {
  readonly post: BoardPost;
  readonly campaign: DealTagCampaign | null;
  readonly phase: CreativePhase;
  readonly onOpen: (post: BoardPost) => void;
  readonly onPhaseChange: (postId: string, next: CreativePhase) => void;
  readonly readOnly: boolean;
}) {
  const { setNodeRef, listeners, isDragging } = useDraggable({ id: post.id, disabled: readOnly });
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <div
      ref={setNodeRef}
      {...(readOnly ? {} : listeners)}
      data-testid={`board-card-${post.id}`}
      data-draggable={readOnly ? "false" : "true"}
      onClick={() => onOpen(post)}
      className={`touch-manipulation ${isDragging ? "opacity-40" : ""}`}
    >
      <CardBody
        post={post}
        campaign={campaign}
        className="cursor-pointer hover:border-themed-strong"
        onOpen={() => onOpen(post)}
        mover={
          <span onClick={stop} onMouseDown={stop} onTouchStart={stop} onKeyDown={stop}>
            <StatusPicker
              current={phase}
              disabled={readOnly}
              onSelect={(next) => onPhaseChange(post.id, next)}
            >
              <span
                className={`flex h-6 w-6 items-center justify-center rounded text-themed-dim transition-colors ${
                  readOnly
                    ? "opacity-40"
                    : "group-hover/phase:bg-[var(--surface-hover)] group-hover/phase:text-themed"
                }`}
                title={readOnly ? "Read-only while viewing as" : "Move to…"}
              >
                <ArrowRightLeft aria-hidden className="h-3.5 w-3.5" />
              </span>
            </StatusPicker>
          </span>
        }
      />
    </div>
  );
}

/** The card's face. Shared by the in-column card and the drag overlay. */
function CardBody({
  post,
  campaign,
  className = "",
  onOpen,
  mover,
}: {
  readonly post: BoardPost;
  readonly campaign: DealTagCampaign | null;
  readonly className?: string;
  readonly onOpen?: () => void;
  readonly mover?: React.ReactNode;
}) {
  const title = derivePostTitle(post);
  const platforms = platformsForPost(post as unknown as PlannerPost);
  const hint = STATUS_HINT[post.status];
  const thumb = post.video?.thumbnailUrl ?? null;
  return (
    <div
      className={`rounded-md border border-themed bg-[var(--surface-secondary)] p-2 transition-colors ${className}`}
    >
      <div className="flex items-start gap-2">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded bg-[var(--surface-hover)]">
          {post.video?.id ? (
            <VideoThumbnail videoId={post.video.id} preloadedUrl={thumb ?? undefined} />
          ) : (
            <ImageIcon aria-hidden className="h-4 w-4 text-themed-dim" />
          )}
        </div>
        {onOpen ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpen();
            }}
            className="line-clamp-2 min-w-0 flex-1 break-words rounded-sm text-left text-[13px] font-medium leading-[18px] text-themed"
          >
            {title}
          </button>
        ) : (
          <p className="line-clamp-2 min-w-0 flex-1 break-words text-[13px] font-medium leading-[18px] text-themed">
            {title}
          </p>
        )}
        {mover && <div className="-mr-0.5 -mt-0.5 shrink-0">{mover}</div>}
      </div>
      <div className="mt-2 flex min-w-0 items-center gap-2">
        <DealTag campaign={campaign} size="sm" className="min-w-0 flex-1" />
        <span className="nums shrink-0 text-[11px] text-themed-muted">
          {formatScheduled(post.scheduledAt)}
        </span>
      </div>
      {(platforms.length > 0 || hint) && (
        <div className="mt-1.5 flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-themed-muted">
            {platforms.map((p) => {
              const Glyph = PLATFORM_GLYPH[p];
              return Glyph ? (
                <span key={p} title={p} className="flex">
                  <Glyph className="h-3 w-3" />
                  <span className="sr-only">{p}</span>
                </span>
              ) : null;
            })}
          </span>
          {hint && (
            <span
              className={`text-[11px] font-medium ${hint.className}`}
              data-testid={`board-hint-${post.id}`}
            >
              {hint.label}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function BoardSkeleton() {
  return (
    <div
      className="max-w-full overflow-x-hidden"
      data-testid="planner-board-loading"
      aria-busy="true"
      aria-label="Loading board"
    >
      <div className="flex w-max gap-3">
        {PHASE_ORDER.map((phase, i) => (
          <div key={phase} className="w-[272px] shrink-0 p-1.5">
            <div className="px-1 pb-2">
              <div className="h-[3px] rounded-full bg-[var(--surface-hover)]" />
              <div className="mt-2 h-4 w-20 animate-pulse rounded bg-[var(--surface-hover)]" />
            </div>
            <div className="flex flex-col gap-1.5">
              {Array.from({ length: 3 - (i % 2) }, (_, k) => (
                <div
                  key={k}
                  className="h-[92px] animate-pulse rounded-md border border-themed bg-[var(--surface-secondary)]"
                />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
