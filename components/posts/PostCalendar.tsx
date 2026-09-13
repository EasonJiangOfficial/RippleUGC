"use client";

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Badge } from "@/components/ui/Badge";
import { MeaningIcon } from "@/components/ui/MeaningIcon";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
import { isSwelloEditUnconfirmed, SWELLO_EDIT_UNCONFIRMED, SWELLO_EDIT_LOCKED } from "@/lib/swello/edit-response";
import { motion, AnimatePresence } from "framer-motion";
import {
  ChevronLeft,
  ChevronRight,
  Facebook,
  Instagram,
  Youtube,
  CalendarDays,
  Plus,
  Video,
  GripVertical,
  Calendar as CalendarIcon,
  LayoutGrid,
  List,
} from "lucide-react";
import {
  addDays,
  addMonths,
  addWeeks,
  format,
  isSameDay,
  set,
  setDate,
  startOfWeek,
  subMonths,
  subWeeks,
} from "date-fns";

import { derivePostTitle } from "@/lib/planner/post-title";
import { displayStatusLabel } from "@/lib/posts/targetless-status";
import { formatHandle } from "@/lib/platform-display";
import { PLANNER_REFRESH_EVENT } from "@/lib/planner/refresh";
import { boostedFreezeLockReason } from "@/lib/scheduling/lead-time";
import { BoostedMark } from "@/components/posts/BoostedMark";
import { ProviderScheduleTimes, providerScheduleLabel } from "@/components/posts/ProviderScheduleTimes";

// ─── Types ──────────────────────────────────────────────────────────────────

interface CalendarPost {
  readonly id: string;
  readonly description: string | null;
  readonly status: string;
  readonly scheduledAt: string;
  readonly premiumRail?: boolean | null;
  readonly video?: { readonly id: string; readonly filename: string };
  readonly targets: readonly {
    readonly id: string;
    readonly remoteScheduledFor?: string | null;
    readonly providerStatus?: string | null;
    readonly igFacebookCrosspost?: boolean | null;
    readonly connectedAccount: { readonly platform: string; readonly username: string };
  }[];
  /**
   * Task #129 — fields lib/posts/targetless-status.ts's mid-pipeline
   * exception needs (a live campaign, an Ultra script-drop, a written
   * script, a linked reference video, or a creativePhase moved off
   * NOT_STARTED). GET /api/posts already ships these as raw ScheduledPost
   * columns; optional here since older cached payloads still typecheck.
   */
  readonly campaignId?: string | null;
  readonly creativePhase?: string;
  readonly ultraScriptDroppedAt?: string | null;
  readonly referenceVideoId?: string | null;
  readonly script?: string | null;
}

type ViewMode = "month" | "week" | "day";

function canDragPost(post: CalendarPost) {
  return post.status === "SCHEDULED" && !boostedFreezeLockReason(post);
}

function CalendarPostDetails({ post }: { post: CalendarPost }) {
  const times = post.targets.flatMap(target => target.remoteScheduledFor && Number.isFinite(Date.parse(target.remoteScheduledFor)) ? [{
    time: target.remoteScheduledFor, label: providerScheduleLabel(target), status: target.providerStatus,
    facebookCrosspost: target.connectedAccount.platform === "INSTAGRAM" && target.igFacebookCrosspost === true,
  }] : []);
  const reason = post.status === "SCHEDULED" ? boostedFreezeLockReason(post) : null;
  if (!post.premiumRail && !times.length && !reason) return null;
  return <div className="min-w-0 space-y-1 whitespace-normal">
    {post.premiumRail && <BoostedMark />}
    {times.length > 0 && <><span className="block text-micro text-themed-dim">Requested <time dateTime={post.scheduledAt}>{format(new Date(post.scheduledAt), "MMM d, h:mm a")}</time></span><ProviderScheduleTimes times={times} compact /></>}
    {reason && <p className="text-micro text-themed-muted" data-testid={`calendar-freeze-${post.id}`}>{reason}</p>}
  </div>;
}

// ─── TikTok Icon ────────────────────────────────────────────────────────────

const TikTokIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 448 512" fill="currentColor">
    <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
  </svg>
);

function PlatformGlyph({
  platform,
  className,
  colored = false,
}: {
  readonly platform: string;
  readonly className?: string;
  readonly colored?: boolean;
}) {
  const p = platform.toLowerCase();
  if (p === "instagram") {
    return <Instagram className={`${className ?? ""}${colored ? " text-[var(--link)]" : ""}`} />;
  }
  if (p === "youtube") {
    return <Youtube className={`${className ?? ""}${colored ? " text-[var(--color-danger)]" : ""}`} />;
  }
  if (p === "facebook") {
    return (
      <Facebook
        className={`${className ?? ""}${colored ? " text-[var(--chart-facebook)]" : ""}`}
      />
    );
  }
  return <TikTokIcon className={className} />;
}

// ─── Status color helpers ───────────────────────────────────────────────────

const STATUS_COLORS: Record<string, string> = {
  PUBLISHED: "bg-[color-mix(in_srgb,var(--color-success)_20%,transparent)] border-[color-mix(in_srgb,var(--color-success)_40%,transparent)] text-[var(--color-success)]",
  FAILED: "bg-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] border-[color-mix(in_srgb,var(--color-danger)_40%,transparent)] text-[var(--color-danger)]",
  SCHEDULED: "bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)] text-[var(--link)]",
  PUBLISHING: "bg-[color-mix(in_srgb,var(--color-warning)_20%,transparent)] border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] text-[var(--color-warning)]",
  CANCELLED: "bg-[color-mix(in_srgb,var(--foreground)_10%,transparent)] border-[var(--border-strong)] text-[var(--text-muted)]",
};

const STATUS_DOT_COLORS: Record<string, string> = {
  PUBLISHED: "bg-[var(--color-success)]",
  FAILED: "bg-[var(--color-danger)]",
  SCHEDULED: "bg-[var(--color-primary)]",
  PUBLISHING: "bg-[var(--color-warning)]",
  CANCELLED: "bg-[var(--text-faint)]",
};

function getStatusBadgeVariant(status: string) {
  switch (status) {
    case "PUBLISHED": return "success" as const;
    case "FAILED": return "error" as const;
    case "SCHEDULED": return "default" as const;
    default: return "glass" as const;
  }
}

/**
 * Owner 2026-08-03 (raised twice): "there shouldn't be this incomplete
 * thing... on the rows". Task #129's red "Incomplete" pill used to render
 * here for a targetless SCHEDULED row; it does not anymore.
 *
 * But dropping the pill alone let this badge fall back to printing
 * `post.status` — "SCHEDULED" — on exactly the rows where that word is false
 * (the publish worker requires `targets.length > 0`, so the post can never
 * go out). That is the false promise task #129 was created to remove, and
 * re-introducing it is not what "remove the pill" asked for.
 *
 * So the pill is gone and so is the lie: the ORDINARY badge, same variant and
 * same weight, with no icon and no alert colour, simply reads the honest
 * label. Nothing is added to the row.
 *
 * The list view (components/posts/PostPlannerTable.tsx) needs no equivalent —
 * it renders creative PHASE, not status, so it never made the claim.
 */
function StatusBadge({ post }: { post: CalendarPost }) {
  const label = displayStatusLabel({
    status: post.status,
    videoId: post.video?.id ?? null,
    targetCount: post.targets.length,
    campaignId: post.campaignId ?? null,
    creativePhase: post.creativePhase ?? "NOT_STARTED",
    ultraScriptDroppedAt: post.ultraScriptDroppedAt ?? null,
    referenceVideoId: post.referenceVideoId ?? null,
    script: post.script ?? null,
  });
  return <Badge variant={getStatusBadgeVariant(post.status)}>{label}</Badge>;
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function getDaysInMonth(year: number, month: number) {
  return new Date(year, month + 1, 0).getDate();
}

function getFirstDayOfMonth(year: number, month: number) {
  return new Date(year, month, 1).getDay();
}

function getWeekDays(date: Date): Date[] {
  const start = startOfWeek(date);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

function getHours(): number[] {
  return Array.from({ length: 24 }, (_, i) => i);
}

// ─── Compact post card (used in week/day views) ─────────────────────────────

function CalendarPostCard({
  post,
  onDragStart,
  compact = false,
}: {
  readonly post: CalendarPost;
  readonly onDragStart?: (e: React.DragEvent, post: CalendarPost) => void;
  readonly compact?: boolean;
}) {
  const statusColor = STATUS_COLORS[post.status] ?? STATUS_COLORS.SCHEDULED;

  return (
    <div
      draggable={canDragPost(post)}
      data-testid={`calendar-post-${post.id}`}
      title={boostedFreezeLockReason(post) ?? undefined}
      onDragStart={(e) => onDragStart?.(e, post)}
      className={`group relative min-w-0 max-w-full overflow-hidden rounded-lg border px-2 py-1.5 text-xs transition-all ${statusColor} ${
        canDragPost(post) ? "cursor-grab active:cursor-grabbing hover:scale-[1.02]" : ""
      }`}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        {canDragPost(post) && (
          <GripVertical className="w-3 h-3 opacity-0 group-hover:opacity-60 transition-opacity shrink-0" />
        )}
        {post.video && (
          <Video className="w-3 h-3 shrink-0 opacity-60" />
        )}
        <span className="min-w-0 truncate font-medium" data-testid={`calendar-title-${post.id}`}>
          {compact
            ? format(new Date(post.scheduledAt), "h:mm a")
            : post.description || "No description"}
        </span>
      </div>
      <CalendarPostDetails post={post} />
      {!compact && (
        <div className="flex items-center gap-1.5 mt-1">
          <span className="text-[10px] opacity-70">
            {format(new Date(post.scheduledAt), "h:mm a")}
          </span>
          <div className="flex gap-1">
            {post.targets.map((t) => (
              <span key={t.id}>
                <PlatformGlyph platform={t.connectedAccount.platform} className="w-2.5 h-2.5" />
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Main Component ─────────────────────────────────────────────────────────

export function PostCalendar() {
  const router = useRouter();
  const toast = useToast();
  const today = new Date();
  const [currentDate, setCurrentDate] = useState<Date>(today);
  const [posts, setPosts] = useState<CalendarPost[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [viewMode, setViewMode] = useState<ViewMode>("month");
  const [selectedDay, setSelectedDay] = useState<number | null>(null);
  const [draggedPost, setDraggedPost] = useState<CalendarPost | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const fetchPosts = useCallback(async () => {
    setFetchError(null);
    try {
      const res = await fetch("/api/posts");
      if (!res.ok) {
        setFetchError("Failed to load posts. Please try again.");
        return;
      }
      const data = await res.json();
      setPosts(data);
    } catch (err) {
      console.error("Failed to fetch posts:", err);
      setFetchError("Could not connect to the server. Please check your connection and try again.");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchPosts();
  }, [fetchPosts]);

  useEffect(() => {
    const handler = () => {
      void fetchPosts();
    };
    window.addEventListener(PLANNER_REFRESH_EVENT, handler);
    return () => window.removeEventListener(PLANNER_REFRESH_EVENT, handler);
  }, [fetchPosts]);

  // ─── Reschedule via PATCH ───────────────────────────────────────────────

  const reschedulePost = async (postId: string, newDate: Date) => {
    const post = posts.find(row => row.id === postId);
    const reason = post && boostedFreezeLockReason(post);
    if (reason) { toast.warning(reason); return; }
    if (newDate <= new Date()) {
      toast.warning("Can't reschedule to a past time.");
      return;
    }

    try {
      const res = await fetch(`/api/posts/${postId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scheduledAt: newDate.toISOString() }),
      });

      // safeJson never throws — a 500 with an empty body used to make the
      // old `res.json()` call throw "Unexpected end of JSON input" straight
      // into the user-facing toast below.
      const data = await safeJson<{ error?: string }>(res);
      if (!res.ok || data === null) {
        toast.error(
          res.status === 423 ? SWELLO_EDIT_LOCKED : data?.error ?? `Failed to reschedule post (HTTP ${res.status}).`,
        );
        return;
      }

      if (isSwelloEditUnconfirmed(res.status, data)) {
        toast.warning(SWELLO_EDIT_UNCONFIRMED);
        return;
      }
      toast.success("Post rescheduled!");
      await fetchPosts();
    } catch {
      toast.error("Failed to reschedule post.");
    }
  };

  // ─── Drag handlers ─────────────────────────────────────────────────────

  const handleDragStart = (e: React.DragEvent, post: CalendarPost) => {
    if (!canDragPost(post)) { e.preventDefault(); setDraggedPost(null); return; }
    setDraggedPost(post);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  };

  const handleDropOnDate = (targetDate: Date) => {
    if (!draggedPost) return;

    // Keep the original time but change the date
    const original = new Date(draggedPost.scheduledAt);
    const newDate = set(targetDate, {
      hours: original.getHours(),
      minutes: original.getMinutes(),
      seconds: 0,
      milliseconds: 0,
    });

    reschedulePost(draggedPost.id, newDate);
    setDraggedPost(null);
  };

  const handleDropOnHour = (targetDate: Date, hour: number) => {
    if (!draggedPost) return;

    const original = new Date(draggedPost.scheduledAt);
    const newDate = set(targetDate, {
      hours: hour,
      minutes: original.getMinutes(),
      seconds: 0,
      milliseconds: 0,
    });

    reschedulePost(draggedPost.id, newDate);
    setDraggedPost(null);
  };

  // ─── Click-to-create ───────────────────────────────────────────────────

  /**
   * ⛳ ONE ROUTE FOR ALL EIGHT "create on this day" AFFORDANCES.
   *
   * `tab=new` is stated rather than left to the page's default. The calendar is
   * reached at `?tab=planner`, so a bare `?scheduledAt=` used to drop the tab
   * and rely on "unknown tab falls back to the composer" — true today, and
   * exactly the kind of default a later change silently reverses, which would
   * land the creator back on the list they clicked out of.
   *
   * `scheduledAt` is an ISO instant; `NewVideoComposer` reads it on mount and
   * ignores a past one (see its own note).
   */
  const openComposerAt = (when: Date) => {
    router.push(
      `/posts/create?tab=new&scheduledAt=${encodeURIComponent(when.toISOString())}`,
    );
  };

  const handleCreateOnDate = (date: Date) => {
    openComposerAt(
      set(date, { hours: 12, minutes: 0, seconds: 0, milliseconds: 0 }),
    );
  };

  const handleCreateOnHour = (date: Date, hour: number) => {
    openComposerAt(
      set(date, { hours: hour, minutes: 0, seconds: 0, milliseconds: 0 }),
    );
  };

  // ─── Navigation ────────────────────────────────────────────────────────

  const goBack = () => {
    setSelectedDay(null);
    if (viewMode === "month") setCurrentDate((d) => subMonths(d, 1));
    else if (viewMode === "week") setCurrentDate((d) => subWeeks(d, 1));
    else setCurrentDate((d) => addDays(d, -1));
  };

  const goForward = () => {
    setSelectedDay(null);
    if (viewMode === "month") setCurrentDate((d) => addMonths(d, 1));
    else if (viewMode === "week") setCurrentDate((d) => addWeeks(d, 1));
    else setCurrentDate((d) => addDays(d, 1));
  };

  const goToday = () => {
    setCurrentDate(new Date());
    setSelectedDay(null);
  };

  const headerLabel = () => {
    if (viewMode === "month") return format(currentDate, "MMMM yyyy");
    if (viewMode === "week") {
      const weekDays = getWeekDays(currentDate);
      return `${format(weekDays[0], "MMM d")} to ${format(weekDays[6], "MMM d, yyyy")}`;
    }
    return format(currentDate, "EEEE, MMMM d, yyyy");
  };

  // ─── Post grouping helpers ─────────────────────────────────────────────

  const getPostsForDate = (date: Date): CalendarPost[] =>
    posts.filter((p) => isSameDay(new Date(p.scheduledAt), date));

  const getPostsForHour = (date: Date, hour: number): CalendarPost[] =>
    posts.filter((p) => {
      const scheduled = new Date(p.scheduledAt);
      return isSameDay(scheduled, date) && scheduled.getHours() === hour;
    });

  // ─── Month view data ──────────────────────────────────────────────────

  const year = currentDate.getFullYear();
  const month = currentDate.getMonth();
  const daysInMonth = getDaysInMonth(year, month);
  const firstDay = getFirstDayOfMonth(year, month);

  const postsByDay: Record<number, CalendarPost[]> = {};
  for (const post of posts) {
    const d = new Date(post.scheduledAt);
    if (d.getFullYear() === year && d.getMonth() === month) {
      const day = d.getDate();
      if (!postsByDay[day]) postsByDay[day] = [];
      postsByDay[day].push(post);
    }
  }

  const selectedPosts = selectedDay ? (postsByDay[selectedDay] ?? []) : [];

  const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const HOURS = getHours();

  if (isLoading) {
    return (
      <div className="relative flex h-[50vh] items-center justify-center">
        <RippleLoader variant="drop" className="absolute" />
      </div>
    );
  }

  if (fetchError) {
    return (
      <div className="flex h-[50vh] items-center justify-center animate-in fade-in duration-500">
        <Card className="p-8 max-w-md text-center">
          <div className="w-12 h-12 rounded-2xl bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] border border-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] flex items-center justify-center mx-auto mb-4">
            <CalendarDays className="w-6 h-6 text-[var(--color-danger)]" />
          </div>
          <h2 className="text-lg font-semibold text-themed mb-2">Something went wrong</h2>
          <p className="text-sm text-themed-muted mb-5">{fetchError}</p>
          <button
            onClick={() => {
              setIsLoading(true);
              fetchPosts();
            }}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium glass-button-primary transition-all"
          >
            Try again
          </button>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <p className="text-sm text-themed-muted">
            {posts.filter((p) => p.status === "SCHEDULED").length} upcoming ·{" "}
            {posts.filter((p) => p.status === "PUBLISHED").length} published
          </p>
        </div>

        {/* View mode switcher */}
        <div className="flex items-center gap-2">
          <div className="flex rounded-xl overflow-hidden border border-themed">
            {(["month", "week", "day"] as const).map((mode) => (
              <button
                key={mode}
                onClick={() => setViewMode(mode)}
                className={`px-3 py-1.5 text-xs font-medium transition-all capitalize ${
                  viewMode === mode
                    ? "bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] text-[var(--link)]"
                    : "text-themed-muted hover:text-themed hover:bg-[var(--surface-hover)]"
                }`}
              >
                {mode === "month" && <LayoutGrid className="w-3.5 h-3.5 inline mr-1" />}
                {mode === "week" && <CalendarIcon className="w-3.5 h-3.5 inline mr-1" />}
                {mode === "day" && <List className="w-3.5 h-3.5 inline mr-1" />}
                {mode}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Navigation bar */}
      <Card className="p-3">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={goBack}
            aria-label={`Previous ${viewMode}`}
            className="p-2 rounded-xl bg-themed-hover text-themed-muted hover:text-themed transition-all"
          >
            <ChevronLeft className="w-5 h-5" aria-hidden="true" />
          </button>

          <div className="flex items-center gap-3">
            <h2 className="text-lg font-bold text-themed">{headerLabel()}</h2>
            <button
              onClick={goToday}
              className="text-xs px-2.5 py-1 rounded-lg border border-themed text-themed-muted hover:text-themed hover:bg-[var(--surface-hover)] transition-all"
            >
              Today
            </button>
          </div>

          <button
            type="button"
            onClick={goForward}
            aria-label={`Next ${viewMode}`}
            className="p-2 rounded-xl bg-themed-hover text-themed-muted hover:text-themed transition-all"
          >
            <ChevronRight className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>
      </Card>

      {/* ═══════════ EMPTY STATE ═══════════ */}
      {posts.length === 0 && (
        <Card className="p-10 text-center">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center">
            <MeaningIcon meaning="schedule" icon={CalendarDays} tile tileSize={56} className="w-7 h-7" tileClassName="rounded-2xl" />
          </div>
          <h3 className="text-lg font-semibold text-themed mb-2">
            No posts scheduled yet
          </h3>
          <p className="text-sm text-themed-muted mb-6 max-w-sm mx-auto">
            Your calendar is empty. Schedule your first post and it will appear here so you can
            track and manage your content.
          </p>
          <Link
            href="/posts/create"
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-medium glass-button-primary transition-all"
          >
            <Plus className="w-4 h-4" />
            Schedule a Post
          </Link>
        </Card>
      )}

      {/* ═══════════ MONTH VIEW ═══════════ */}
      {viewMode === "month" && (
        <>
          <Card data-tutorial="calendar-grid" className="p-4">
            {/* Weekday headers */}
            <div className="grid grid-cols-7 mb-2">
              {WEEKDAYS.map((day) => (
                <div key={day} className="text-center text-xs font-medium text-themed-dim py-2">
                  {day}
                </div>
              ))}
            </div>

            {/* Calendar grid */}
            <div className="grid grid-cols-7 gap-1">
              {/* Empty cells */}
              {Array.from({ length: firstDay }).map((_, i) => (
                <div key={`empty-${i}`} className="aspect-square" />
              ))}

              {/* Day cells */}
              {Array.from({ length: daysInMonth }).map((_, i) => {
                const day = i + 1;
                const isToday =
                  today.getFullYear() === year &&
                  today.getMonth() === month &&
                  today.getDate() === day;
                const hasPosts = !!postsByDay[day];
                const isSelected = selectedDay === day;
                const dayPosts = (postsByDay[day] ?? []).slice().sort(
                  (a, b) =>
                    new Date(a.scheduledAt).getTime() -
                    new Date(b.scheduledAt).getTime(),
                );
                const cellDate = new Date(year, month, day);
                const VISIBLE_BLOCKS = 3;
                const overflow = Math.max(0, dayPosts.length - VISIBLE_BLOCKS);

                return (
                  <div
                    key={day}
                    onClick={() => setSelectedDay(isSelected ? null : day)}
                    onDoubleClick={() => handleCreateOnDate(cellDate)}
                    onDragOver={handleDragOver}
                    onDrop={() => handleDropOnDate(cellDate)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e: React.KeyboardEvent) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelectedDay(isSelected ? null : day);
                      }
                    }}
                    className={`min-h-[112px] rounded-xl flex flex-col items-stretch pt-1.5 px-1 pb-1 gap-1 transition-all relative border cursor-pointer ${
                      isSelected
                        ? "bg-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] border-[color-mix(in_srgb,var(--color-primary)_50%,transparent)]"
                        : isToday
                        ? "bg-[var(--surface-secondary)] border-[var(--border-strong)]"
                        : "hover:bg-[var(--surface-hover)] border-transparent"
                    }`}
                  >
                    <span
                      className={`text-xs font-medium leading-none px-1 ${
                        isToday ? "text-themed" : "text-themed-muted"
                      }`}
                    >
                      {day}
                    </span>
                    {hasPosts && (
                      <div className="flex flex-col gap-0.5 mt-0.5">
                        {dayPosts.slice(0, VISIBLE_BLOCKS).map((p) => {
                          const colorClass =
                            STATUS_COLORS[p.status] ?? STATUS_COLORS.SCHEDULED;
                          const time = format(new Date(p.scheduledAt), "h:mmaaa");
                          // Same derivation the List view uses, so the two
                          // never disagree about the same post. A row with a
                          // filename but no caption read "Untitled" here while
                          // the List named it — see lib/planner/post-title.ts.
                          const label = derivePostTitle(p);
                          return (
                            <div
                              key={p.id}
                              draggable={canDragPost(p)}
                              data-testid={`calendar-post-${p.id}`}
                              onDragStart={(e: React.DragEvent) => {
                                handleDragStart(e, p);
                              }}
                              onClick={(e: React.MouseEvent) => {
                                e.stopPropagation();
                                router.push(`/posts/${p.id}`);
                              }}
                              title={`${p.status} · ${time} · ${label}${boostedFreezeLockReason(p) ? ` · ${boostedFreezeLockReason(p)}` : ""}`}
                              className={`group min-w-0 w-full overflow-hidden rounded-md border px-1.5 py-0.5 text-[10px] leading-tight text-left transition-all ${colorClass} ${
                                canDragPost(p)
                                  ? "cursor-grab active:cursor-grabbing hover:scale-[1.02]"
                                  : "cursor-pointer hover:opacity-80"
                              }`}
                            >
                              <span className="block min-w-0 truncate" data-testid={`calendar-title-${p.id}`}>
                                <span className="font-semibold">{time}</span>
                                <span className="opacity-80"> · {label}</span>
                              </span>
                              <CalendarPostDetails post={p} />
                            </div>
                          );
                        })}
                        {overflow > 0 && (
                          <button
                            onClick={(e: React.MouseEvent) => {
                              e.stopPropagation();
                              setSelectedDay(day);
                            }}
                            className="text-[10px] text-themed-dim hover:text-themed-muted px-1 py-0.5 text-left transition-colors"
                          >
                            +{overflow} more
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Legend */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mt-4 pt-3 border-t border-themed">
              {Object.entries(STATUS_DOT_COLORS).map(([status, color]) => (
                <div key={status} className="flex items-center gap-1.5">
                  <div className={`w-2 h-2 rounded-full ${color}`} />
                  <span className="text-[10px] text-themed-dim capitalize">
                    {status.toLowerCase()}
                  </span>
                </div>
              ))}
              {/* Mouse-only affordances: double-click and drag do not exist on
                  touch, and unwrapped this string was the widest thing on the
                  page — it is what pushed the body to 456px at a 390 viewport. */}
              <div className="hidden lg:block ml-auto text-[10px] text-themed-dim">
                Double-click to create · Drag to reschedule
              </div>
            </div>
          </Card>

          {/* Selected day detail panel */}
          <AnimatePresence>
            {selectedDay !== null && (
              <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                transition={{ duration: 0.2 }}
              >
                <Card className="p-5">
                  <div className="flex items-center justify-between mb-4 pb-3 border-b border-themed">
                    <div className="flex items-center gap-3">
                      <MeaningIcon meaning="schedule" icon={CalendarDays} className="w-5 h-5" />
                      <h3 className="text-lg font-semibold text-themed">
                        {format(setDate(currentDate, selectedDay), "MMMM d, yyyy")}
                      </h3>
                      <span className="text-sm text-themed-dim">
                        {selectedPosts.length} post{selectedPosts.length !== 1 ? "s" : ""}
                      </span>
                    </div>
                    <button
                      onClick={() =>
                        handleCreateOnDate(new Date(year, month, selectedDay))
                      }
                      className="flex items-center gap-1.5 text-xs text-[var(--link)] hover:underline transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      New Post
                    </button>
                  </div>

                  {selectedPosts.length === 0 ? (
                    <div className="py-8 text-center text-themed-dim">
                      <p>No posts scheduled for this day.</p>
                      <Link
                        href="/posts/create"
                        className="inline-block mt-3 text-[var(--link)] hover:underline text-sm transition-colors"
                      >
                        Schedule a post →
                      </Link>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {selectedPosts
                        .sort(
                          (a, b) =>
                            new Date(a.scheduledAt).getTime() -
                            new Date(b.scheduledAt).getTime()
                        )
                        .map((post) => (
                          <Link
                            key={post.id}
                            href={`/posts/${post.id}`}
                            className="flex items-center justify-between p-3 rounded-xl surface-secondary border border-themed hover:border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] transition-all group"
                          >
                            <div className="flex items-center gap-3 flex-1 min-w-0">
                              {post.video && (
                                <div className="w-8 h-8 rounded-lg bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] border border-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] flex items-center justify-center shrink-0">
                                  <Video className="w-4 h-4 text-[var(--link)]" />
                                </div>
                              )}
                              <div className="flex-1 min-w-0">
                                <p className="text-themed-muted text-sm truncate">
                                  {post.description || (
                                    <span className="italic text-themed-dim">No description</span>
                                  )}
                                </p>
                                <CalendarPostDetails post={post} />
                                <div className="flex items-center gap-3 mt-0.5">
                                  <span className="text-xs text-themed-dim">
                                    {format(new Date(post.scheduledAt), "h:mm a")}
                                  </span>
                                  <div className="flex gap-1.5">
                                    {post.targets.map((t) => (
                                      <div
                                        key={t.id}
                                        className="flex items-center gap-1 text-xs text-themed-muted"
                                      >
                                        <PlatformGlyph
                                          platform={t.connectedAccount.platform}
                                          className="w-3 h-3"
                                          colored
                                        />
                                        <span className="hidden sm:inline">
                                          {formatHandle(t.connectedAccount.username)}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              </div>
                            </div>
                            <StatusBadge post={post} />
                          </Link>
                        ))}
                    </div>
                  )}
                </Card>
              </motion.div>
            )}
          </AnimatePresence>
        </>
      )}

      {/* ═══════════ WEEK VIEW ═══════════ */}
      {viewMode === "week" && (
        <Card className="p-4 overflow-x-auto">
          <div className="min-w-[700px]">
            {/* Day headers */}
            <div className="grid grid-cols-8 gap-1 mb-2">
              <div className="text-xs text-themed-dim py-2 text-center">Time</div>
              {getWeekDays(currentDate).map((d) => {
                const isToday = isSameDay(d, today);
                return (
                  <div
                    key={d.toString()}
                    className={`text-center py-2 rounded-lg ${
                      isToday ? "bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)]" : ""
                    }`}
                  >
                    <div className="text-xs font-medium text-themed-dim">{format(d, "EEE")}</div>
                    <div
                      className={`text-sm font-bold ${
                        isToday ? "text-[var(--link)]" : "text-themed-muted"
                      }`}
                    >
                      {format(d, "d")}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Hour rows */}
            <div className="max-h-[600px] overflow-y-auto space-y-0">
              {HOURS.map((hour) => (
                <div key={hour} className="grid grid-cols-8 gap-1 group/row">
                  {/* Time label */}
                  <div className="text-[10px] text-themed-dim text-right pr-2 py-2 leading-none">
                    {format(set(new Date(), { hours: hour }), "h a")}
                  </div>

                  {/* Day columns */}
                  {getWeekDays(currentDate).map((d) => {
                    const hourPosts = getPostsForHour(d, hour);
                    return (
                      <div
                        key={`${d.toString()}-${hour}`}
                        className="min-h-[40px] border-t border-themed/30 py-0.5 px-0.5 hover:bg-[color-mix(in_srgb,var(--color-primary)_5%,transparent)] transition-colors relative"
                        onDragOver={handleDragOver}
                        onDrop={() => handleDropOnHour(d, hour)}
                        onDoubleClick={() => handleCreateOnHour(d, hour)}
                      >
                        {hourPosts.map((post) => (
                          <CalendarPostCard
                            key={post.id}
                            post={post}
                            onDragStart={handleDragStart}
                            compact
                          />
                        ))}
                        {hourPosts.length === 0 && (
                          <button
                            type="button"
                            onClick={() => handleCreateOnHour(d, hour)}
                            aria-label={`New post on ${format(d, "EEEE, MMMM d")} at ${format(set(d, { hours: hour }), "h:00 a")}`}
                            className="absolute inset-0 opacity-0 group-hover/row:opacity-100 focus:opacity-100 flex items-center justify-center transition-opacity"
                          >
                            <Plus className="w-3 h-3 text-themed-dim" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>

            {/* Legend */}
            <div className="flex items-center gap-4 mt-3 pt-3 border-t border-themed">
              {Object.entries(STATUS_DOT_COLORS).map(([status, color]) => (
                <div key={status} className="flex items-center gap-1.5">
                  <div className={`w-2 h-2 rounded-full ${color}`} />
                  <span className="text-[10px] text-themed-dim capitalize">
                    {status.toLowerCase()}
                  </span>
                </div>
              ))}
              <div className="ml-auto text-[10px] text-themed-dim">
                Click to create · Drag to reschedule
              </div>
            </div>
          </div>
        </Card>
      )}

      {/* ═══════════ DAY VIEW ═══════════ */}
      {viewMode === "day" && (
        <Card className="p-4">
          {/* Day summary */}
          <div className="flex items-center justify-between mb-4 pb-3 border-b border-themed">
            <div className="flex items-center gap-2">
              <span className="text-sm text-themed-muted">
                {getPostsForDate(currentDate).length} post
                {getPostsForDate(currentDate).length !== 1 ? "s" : ""}
              </span>
            </div>
            <button
              onClick={() => handleCreateOnDate(currentDate)}
              className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg glass-button-primary"
            >
              <Plus className="w-3.5 h-3.5" />
              New Post
            </button>
          </div>

          {/* Hour blocks */}
          <div className="max-h-[600px] overflow-y-auto space-y-0">
            {HOURS.map((hour) => {
              const hourPosts = getPostsForHour(currentDate, hour);
              const isCurrentHour =
                isSameDay(today, currentDate) && today.getHours() === hour;

              return (
                <div
                  key={hour}
                  className={`flex gap-3 border-t border-themed/30 min-h-[60px] ${
                    isCurrentHour ? "bg-[color-mix(in_srgb,var(--color-primary)_5%,transparent)]" : ""
                  }`}
                  onDragOver={handleDragOver}
                  onDrop={() => handleDropOnHour(currentDate, hour)}
                >
                  {/* Time label */}
                  <div className="w-16 shrink-0 text-right pr-3 py-3">
                    <span
                      className={`text-xs font-medium ${
                        isCurrentHour ? "text-[var(--link)]" : "text-themed-dim"
                      }`}
                    >
                      {format(set(new Date(), { hours: hour }), "h:00 a")}
                    </span>
                  </div>

                  {/* Posts */}
                  <div
                    className="min-w-0 flex-1 py-1.5 space-y-1 hover:bg-[color-mix(in_srgb,var(--color-primary)_5%,transparent)] transition-colors rounded-lg px-2"
                    onDoubleClick={() => handleCreateOnHour(currentDate, hour)}
                  >
                    {hourPosts.length > 0 ? (
                      hourPosts.map((post) => (
                        <Link
                          key={post.id}
                          href={`/posts/${post.id}`}
                          className="block min-w-0 max-w-full"
                          draggable={false}
                        >
                          <div
                            draggable={canDragPost(post)}
                            data-testid={`calendar-post-${post.id}`}
                            title={boostedFreezeLockReason(post) ?? undefined}
                            onDragStart={(e) => handleDragStart(e, post)}
                            className={`flex min-w-0 max-w-full overflow-hidden items-center justify-between p-3 rounded-xl border transition-all hover:scale-[1.01] ${
                              STATUS_COLORS[post.status] ?? STATUS_COLORS.SCHEDULED
                            } ${
                              canDragPost(post)
                                ? "cursor-grab active:cursor-grabbing"
                                : ""
                            }`}
                          >
                            <div className="flex items-center gap-3 flex-1 min-w-0">
                              {canDragPost(post) && (
                                <GripVertical className="w-4 h-4 opacity-40 shrink-0" />
                              )}
                              {post.video && (
                                <div className="w-8 h-8 rounded-lg bg-[var(--surface-secondary)] flex items-center justify-center shrink-0">
                                  <Video className="w-4 h-4" />
                                </div>
                              )}
                              <div className="flex-1 min-w-0">
                                <CalendarPostDetails post={post} />
                                <p className="min-w-0 text-sm font-medium truncate" data-testid={`calendar-title-${post.id}`}>
                                  {post.description || "No description"}
                                </p>
                                <div className="flex items-center gap-2 mt-0.5">
                                  <span className="text-[10px] opacity-70">
                                    {format(new Date(post.scheduledAt), "h:mm a")}
                                  </span>
                                  <div className="flex gap-1">
                                    {post.targets.map((t) => (
                                      <div
                                        key={t.id}
                                        className="flex items-center gap-1 text-[10px] opacity-70"
                                      >
                                        <PlatformGlyph
                                          platform={t.connectedAccount.platform}
                                          className="w-3 h-3"
                                        />
                                        {formatHandle(t.connectedAccount.username)}
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              </div>
                            </div>
                            <StatusBadge post={post} />
                          </div>
                        </Link>
                      ))
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleCreateOnHour(currentDate, hour)}
                        aria-label={`New post at ${format(set(currentDate, { hours: hour }), "h:00 a")}`}
                        className="w-full h-full min-h-[40px] flex items-center justify-center opacity-0 hover:opacity-100 focus:opacity-100 transition-opacity"
                      >
                        <Plus className="w-3.5 h-3.5 text-themed-dim" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Legend */}
          <div className="flex items-center gap-4 mt-3 pt-3 border-t border-themed">
            {Object.entries(STATUS_DOT_COLORS).map(([status, color]) => (
              <div key={status} className="flex items-center gap-1.5">
                <div className={`w-2 h-2 rounded-full ${color}`} />
                <span className="text-[10px] text-themed-dim capitalize">
                  {status.toLowerCase()}
                </span>
              </div>
            ))}
            <div className="ml-auto text-[10px] text-themed-dim">
              Double-click to create · Drag to reschedule
            </div>
          </div>
        </Card>
      )}

    </div>
  );
}
