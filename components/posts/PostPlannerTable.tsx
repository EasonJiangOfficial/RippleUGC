"use client";

/**
 * PostPlannerTable — Notion-style database table for the post planner.
 *
 * Visual model (matching a Notion database with toggled grouping):
 *   ─── ▼ Scheduled ──────────────────────────── 12 posts ──
 *     ▼ liftoff                                       6
 *        ┌─ Aa Name      Status   Platforms  Reference  Scheduled  Views
 *        │  Post 1       Scheduled  ig tt    + Add ref  May 22     —
 *        │  Post 2       Scheduled  yt       (thumb)…   May 23     —
 *        + New page
 *     ▼ phrasly                                       6
 *        ...
 *   ─── ▶ Published ──────────────────────────── 4 posts ──
 *
 * Wiring:
 *   - Fetches `/api/posts` + `/api/campaigns` (same as PostPlanner).
 *   - Polls every 15s to mirror PostPlanner behavior.
 *   - Listens for `ripple:planner-refresh` window events.
 *   - Row click → `onRowClick(campaignId, scheduledDate, postId)`, the
 *     existing slideout signature used by PlannerSlideout.
 *
 * State:
 *   - `deviations` Set<string> persisted in localStorage via
 *     lib/planner/collapse-state.ts (default expand/collapse computed there).
 *   - `query` for the search bar (filters by description or brand label).
 */

import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  ChevronRight,
  Type as TypeIcon,
  CircleDot,
  Link as LinkIcon,
  CalendarDays,
  Eye,
  Plus,
  Search,
  Inbox,
  Image as ImageIcon,
  Video as VideoIcon,
} from "lucide-react";
import { format, parseISO } from "date-fns";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
import { InstagramIcon, TikTokIcon, YouTubeIcon } from "@/components/ui/PlatformIcon";
import { useToast } from "@/lib/toast-context";
import { StatusPicker } from "@/components/posts/StatusPicker";
import {
  ReferenceVideoCell,
  type ReferenceVideoCellPost,
} from "@/components/posts/ReferenceVideoCell";
import {
  applyOptimisticStatus,
  mergeWithPending,
  rollbackStatus,
  toastMessageForError,
} from "@/lib/planner/status-picker";
import {
  applyReferenceVideoChange,
  mergeReferenceVideoWithPending,
  type ReferenceVideoChange,
} from "@/lib/planner/reference-video-state";
import {
  coerceStatus,
  deriveSlideoutArgs,
  groupPosts,
  STATUS_PILL_STYLES,
  totalViewsForPost,
  platformsForPost,
  type PlannerCampaign,
  type PlannerPost,
  type StatusGroup,
  type BrandGroup,
  type PostStatus,
} from "@/lib/planner/grouping";
import { EmptyStatusRow } from "@/components/posts/EmptyStatusRow";
import {
  isStatusExpanded,
  isBrandExpanded,
  readDeviationSet,
  writeDeviationSet,
  toggleStatusKey,
  toggleBrandKey,
} from "@/lib/planner/collapse-state";
import {
  DEFAULT_VIEW,
  readView,
  visiblePostsForView,
  writeView,
  type PlannerView,
} from "@/lib/planner/view-state";
import {
  QUICK_ADD_SLOT,
  buildSections,
  deriveAddPostArgs,
} from "@/lib/planner/sections";

// ─── Props ─────────────────────────────────────────────────────────────────

export interface PostPlannerTableProps {
  /**
   * Open the existing PlannerSlideout. Matches the legacy PostPlanner
   * `onBlockClick` signature so the wiring in app/posts/create/page.tsx
   * stays unchanged.
   */
  onRowClick: (
    campaignId: string,
    date: string,
    postId?: string,
    slotIndex?: number,
  ) => void;
  /** Increment to force a data refresh (set by parent after slideout closes). */
  refreshKey?: number;
}

// ─── Local API types (mirrors the JSON returned by /api/posts) ─────────────

interface ApiCampaign {
  id: string;
  name: string;
  color: string | null;
  brandId: string | null;
  brand?: { id: string; brandName: string | null } | null;
}

interface ApiTarget {
  viewCount: number | null;
  connectedAccount: { platform: string } | null;
}

interface ApiPost {
  id: string;
  status: string;
  description: string | null;
  scheduledAt: string;
  campaignId: string | null;
  video?: { id: string; filename: string; thumbnailUrl: string | null } | null;
  targets?: ApiTarget[];
  // Reference-video link fields (additive, nullable — backend ships these
  // on every GET /api/posts response when the columns are populated).
  referenceVideoType?: "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO" | null;
  referenceVideoId?: string | null;
  referenceVideoSnapshot?: unknown;
}

// ─── Platform icon strip ───────────────────────────────────────────────────

function PlatformGlyph({ platform }: { platform: string }) {
  const common = "w-3.5 h-3.5";
  switch (platform) {
    case "instagram":
      return <InstagramIcon className={`${common} text-[var(--color-instagram)]`} />;
    case "tiktok":
      return <TikTokIcon className={`${common} text-themed`} />;
    case "youtube":
      return <YouTubeIcon className={common} />;
    default:
      return (
        <span className="text-[10px] text-themed-dim uppercase">
          {platform.slice(0, 2)}
        </span>
      );
  }
}

// ─── Helpers ───────────────────────────────────────────────────────────────

function formatViews(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return String(n);
}

function formatScheduled(iso: string): string {
  try {
    const d = parseISO(iso);
    return format(d, "MMM d, h:mm a");
  } catch {
    return iso;
  }
}

function firstLine(text: string | null): string {
  if (!text) return "(untitled)";
  const trimmed = text.trim();
  if (!trimmed) return "(untitled)";
  const line = trimmed.split("\n")[0];
  return line.length > 80 ? `${line.slice(0, 80)}…` : line;
}

// Filter posts by query (description contains OR brand label contains).
function matchesQuery(
  post: PlannerPost,
  brandLabel: string,
  query: string,
): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  if (brandLabel.includes(q)) return true;
  return (post.description ?? "").toLowerCase().includes(q);
}

// ─── Main component ────────────────────────────────────────────────────────

export function PostPlannerTable({
  onRowClick,
  refreshKey,
}: PostPlannerTableProps) {
  const toast = useToast();
  const [campaigns, setCampaigns] = useState<ApiCampaign[]>([]);
  const [posts, setPosts] = useState<ApiPost[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [query, setQuery] = useState("");
  /**
   * In-flight status mutations keyed by post id. The value is the post's
   * status BEFORE the optimistic write — used by the rollback path so we
   * can revert the row to its previous group/position on a 4xx/5xx response.
   *
   * Tracking it here (rather than threading rollback state through the
   * StatusPicker) keeps the picker dumb and centralizes "the row currently
   * has a pending mutation" knowledge in the parent, where we can both:
   *   - Disable the picker on the affected row to prevent double-mutations.
   *   - Suppress polling-based status overwrites for that row (we don't
   *     want a stale poll response clobbering the optimistic value mid-write).
   */
  const [pendingStatus, setPendingStatus] = useState<
    ReadonlyMap<string, PostStatus>
  >(() => new Map());
  // Ref mirror so the polling fetch (stable useCallback) reads the LATEST
  // pending set without re-creating the closure on every mutation.
  //
  // Updated SYNCHRONOUSLY at every mutation site below — not via useEffect.
  // codex-review-3: a useEffect-based mirror lags by a render, leaving a
  // window where setPendingStatus has run but the ref still reads empty.
  // A poll resolving in that window would call mergeWithPending with an
  // empty Map and clobber the optimistic write.
  const pendingStatusRef = useRef<ReadonlyMap<string, PostStatus>>(new Map());

  /**
   * In-flight reference-video mutations keyed by post id. Used the same
   * way as pendingStatus: a row in this set has the LOCAL reference
   * fields preserved across polling refreshes so a stale 15s poll
   * doesn't bounce the chip back to its pre-mutation state
   * (codex-review-pass-2-2).
   *
   * Stored as a ref because the polling fetch needs the LATEST value
   * synchronously, not the value captured when fetchData's closure was
   * created.
   */
  const pendingRefVideoRef = useRef<Set<string>>(new Set());

  // View tab — "active" hides terminal-status posts, "all" shows everything.
  // We start with DEFAULT_VIEW for SSR consistency, then hydrate from
  // localStorage after mount (mirrors the deviations pattern below).
  const [view, setView] = useState<PlannerView>(DEFAULT_VIEW);
  const [deviations, setDeviations] = useState<Set<string>>(() => new Set());
  const [today, setToday] = useState<string>(() => format(new Date(), "yyyy-MM-dd"));
  const prevRefreshKey = useRef(refreshKey);

  // ─── Data fetch ──────────────────────────────────────────────────────────
  //
  // The planner triggers fetchData from FOUR places (initial mount,
  // refreshKey change, 15s poll, ripple:planner-refresh event). Without
  // ordering protection, a stale request that completes late can clobber a
  // fresher result. Use a monotonic sequence id: only apply the response if
  // it's still the most recent issued request.

  // Mutator that keeps pendingStatusRef in lock-step with setPendingStatus.
  // Call this from every mutation site so the ref is current BEFORE any
  // setPosts / setPendingStatus call returns, eliminating the lag window
  // a useEffect-based mirror would leave open.
  const setPendingStatusSafe = useCallback(
    (
      updater: (
        prev: ReadonlyMap<string, PostStatus>,
      ) => ReadonlyMap<string, PostStatus>,
    ) => {
      const next = updater(pendingStatusRef.current);
      pendingStatusRef.current = next;
      setPendingStatus(next);
    },
    [],
  );

  const fetchSeq = useRef(0);

  const fetchData = useCallback(async () => {
    const mySeq = ++fetchSeq.current;
    try {
      const [campaignsRes, postsRes] = await Promise.all([
        fetch("/api/campaigns"),
        fetch("/api/posts"),
      ]);
      if (!campaignsRes.ok || !postsRes.ok) return;
      const campaignsData = (await campaignsRes.json()) as ApiCampaign[];
      const postsData = (await postsRes.json()) as ApiPost[];
      // Drop the result if a newer request was issued while we awaited.
      if (mySeq !== fetchSeq.current) return;
      setCampaigns(campaignsData);
      // Merge incoming server posts with any locally-pending optimistic
      // writes so a stale 15s poll doesn't clobber an in-flight mutation:
      //   * Status picker — pendingStatusRef (codex-review-2)
      //   * Reference video — pendingRefVideoRef (codex-review-pass-2-2)
      setPosts((prev) => {
        const statusMerged = mergeWithPending(
          postsData,
          prev,
          pendingStatusRef.current,
        );
        return mergeReferenceVideoWithPending(
          statusMerged,
          prev,
          pendingRefVideoRef.current,
        ) as ApiPost[];
      });
    } catch (err) {
      // Surface in dev — recoverable in prod via the next poll cycle.
      // eslint-disable-next-line no-console
      console.warn("[planner-table] data fetch failed:", err);
    } finally {
      // Only flip loading off for the latest request, otherwise we may
      // hide the spinner before the latest one completes.
      if (mySeq === fetchSeq.current) setIsLoading(false);
    }
  }, []);

  // Initial fetch + load collapse state from localStorage (after mount only).
  useEffect(() => {
    fetchData();
    setDeviations(readDeviationSet());
    setView(readView());
  }, [fetchData]);

  // Refresh on refreshKey change.
  useEffect(() => {
    if (prevRefreshKey.current !== refreshKey) {
      prevRefreshKey.current = refreshKey;
      fetchData();
    }
  }, [refreshKey, fetchData]);

  // Poll every 15s.
  useEffect(() => {
    const id = setInterval(() => fetchData(), 15_000);
    return () => clearInterval(id);
  }, [fetchData]);

  // External refresh signal (kept compatible with the existing
  // `ripple:planner-refresh` event used elsewhere in the app).
  useEffect(() => {
    const handler = () => fetchData();
    window.addEventListener("ripple:planner-refresh", handler);
    return () => window.removeEventListener("ripple:planner-refresh", handler);
  }, [fetchData]);

  // Recompute "today" at midnight so the "+ New page" button targets the
  // correct date if the user leaves the page open across days.
  useEffect(() => {
    const id = setInterval(() => {
      const nowKey = format(new Date(), "yyyy-MM-dd");
      setToday((prev) => (prev === nowKey ? prev : nowKey));
    }, 60_000);
    return () => clearInterval(id);
  }, []);

  // ─── Group computation ──────────────────────────────────────────────────

  // View filter — applied BEFORE grouping so empty terminal status groups
  // disappear entirely in "active" view (no orphan headers). The grouping
  // logic already drops zero-post status buckets, so reducing the input set
  // is the cleanest way to hide them. Delegated to visiblePostsForView so
  // the same filter runs in tests (no parallel re-implementation).
  //
  // We do NOT overlay `pendingStatus` here. The optimistic write directly
  // mutates `posts` immediately (so the row jumps to the new group right
  // away). pendingStatus tracks the PRE-mutation status so a 4xx/5xx
  // rollback can restore the original — it isn't a source-of-truth for
  // the current displayed status.
  const visiblePosts: PlannerPost[] = useMemo(() => {
    return visiblePostsForView(posts as PlannerPost[], view);
  }, [posts, view]);

  const grouped: StatusGroup[] = useMemo(() => {
    return groupPosts(visiblePosts, campaigns as PlannerCampaign[]);
  }, [visiblePosts, campaigns]);

  // Apply search filter — produces a parallel structure where empty groups
  // are dropped so the search results look clean.
  const filtered: StatusGroup[] = useMemo(() => {
    if (!query.trim()) return grouped;
    const out: StatusGroup[] = [];
    for (const status of grouped) {
      const brandGroups: BrandGroup[] = [];
      for (const brand of status.brandGroups) {
        const keptPosts = brand.posts.filter((p) =>
          matchesQuery(p, brand.label, query),
        );
        if (keptPosts.length === 0) continue;
        brandGroups.push({ ...brand, posts: keptPosts });
      }
      if (brandGroups.length === 0) continue;
      const totalPosts = brandGroups.reduce((acc, g) => acc + g.posts.length, 0);
      out.push({ status: status.status, totalPosts, brandGroups });
    }
    return out;
  }, [grouped, query]);

  // Total post count across the user-visible structure — used by the
  // "{n} posts" indicator next to the search input.
  const totalVisiblePosts = useMemo(
    () => filtered.reduce((acc, g) => acc + g.totalPosts, 0),
    [filtered],
  );

  /**
   * Section list that's actually rendered. Delegated to a pure helper so
   * both production rendering and unit tests call the SAME function
   * (no parallel re-implementation). See lib/planner/sections.ts.
   */
  const sections = useMemo(
    () => buildSections(filtered, view, query),
    [filtered, view, query],
  );

  // ─── Toggle handlers ────────────────────────────────────────────────────

  const handleToggleStatus = useCallback((status: PostStatus) => {
    setDeviations((prev) => {
      const next = toggleStatusKey(status, prev);
      writeDeviationSet(next);
      return next;
    });
  }, []);

  const handleToggleBrand = useCallback(
    (status: PostStatus, groupKey: string) => {
      setDeviations((prev) => {
        const next = toggleBrandKey(status, groupKey, prev);
        writeDeviationSet(next);
        return next;
      });
    },
    [],
  );

  // ─── View tab change ────────────────────────────────────────────────────

  const handleViewChange = useCallback((next: PlannerView) => {
    setView((prev) => {
      if (prev === next) return prev;
      writeView(next);
      return next;
    });
  }, []);

  // ─── Row interaction ────────────────────────────────────────────────────

  const handleRowClick = useCallback(
    (post: ApiPost) => {
      const args = deriveSlideoutArgs(post as PlannerPost, today);
      onRowClick(args.campaignId, args.date, args.postId);
    },
    [onRowClick, today],
  );

  // ─── Status-picker mutation ─────────────────────────────────────────────
  //
  // Flow:
  //   1. Snapshot the row's CURRENT status so we can roll back on failure.
  //   2. Optimistically patch the local `posts` array (row jumps to new
  //      group instantly).
  //   3. PATCH /api/posts/[id]. On non-OK, restore the row to its snapshot
  //      and surface the server's structured error body via the toast.
  //   4. On OK, the existing 15s poll / ripple:planner-refresh listener
  //      will pick up the server's canonical row state — no extra fetch
  //      needed (and an extra fetch racing the pending state would re-
  //      complicate the rollback path).
  const handleStatusChange = useCallback(
    async (postId: string, nextStatus: PostStatus) => {
      // Delegate the optimistic-write logic to the extracted reducer so
      // production and the unit tests call the SAME pure function
      // (codex-review-2).
      const { posts: optimistic, previousStatus } = applyOptimisticStatus(
        posts,
        postId,
        nextStatus,
      );
      if (previousStatus === null) return; // unknown post id or no-op

      // Mark this row as having a pending mutation: protects against
      // double-clicks AND ensures the polling fetch's mergeWithPending
      // call preserves the optimistic status until PATCH confirms. The
      // Safe variant updates the ref BEFORE state so a poll resolving
      // immediately can't see a stale empty pending set.
      setPendingStatusSafe((prev) => {
        const next = new Map(prev);
        next.set(postId, previousStatus);
        return next;
      });
      setPosts(optimistic);

      try {
        const res = await fetch(`/api/posts/${postId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: nextStatus }),
        });
        if (!res.ok) {
          let body: unknown = null;
          try {
            body = await res.json();
          } catch {
            // Tolerate empty / non-JSON bodies — toastMessageForError
            // falls back to its generic copy.
          }
          setPosts((prev) => rollbackStatus(prev, postId, previousStatus));
          toast.error(toastMessageForError(body));
        }
      } catch (err) {
        setPosts((prev) => rollbackStatus(prev, postId, previousStatus));
        toast.error(
          err instanceof Error ? err.message : "Network error changing status",
        );
      } finally {
        setPendingStatusSafe((prev) => {
          if (!prev.has(postId)) return prev;
          const next = new Map(prev);
          next.delete(postId);
          return next;
        });
      }
    },
    [posts, toast, setPendingStatusSafe],
  );

  /**
   * "+ New page" inside a brand group → open the slideout pre-filled with
   * that campaign and today's date (mirrors the existing "Add post" CTA).
   *
   * `slotIndex` uses the shared QUICK_ADD_SLOT constant (see
   * lib/planner/sections.ts) so per-brand and per-section quick-adds share
   * the same draft auto-save key behavior.
   */
  const handleNewInBrand = useCallback(
    (campaignId: string) => {
      onRowClick(campaignId, today, undefined, QUICK_ADD_SLOT);
    },
    [onRowClick, today],
  );

  /**
   * "Add a post" from a per-section EmptyStatusRow (empty placeholder OR
   * footer). Delegates the args shape to the pure `deriveAddPostArgs`
   * helper so both production wiring and the unit tests exercise the
   * SAME function (no parallel mirror in tests).
   *
   * The status arg is intentionally unused — the slideout doesn't yet
   * accept a status prefill, so new posts always land in SCHEDULED. The
   * EmptyStatusRow copy reflects that honestly ("Add a new post"); the
   * aria-label still names the section for screen-reader navigation.
   */
  const handleAddToStatus = useCallback(
    (_status: PostStatus) => {
      void _status; // reserved for future slideout prefill support
      const args = deriveAddPostArgs(today);
      onRowClick(args.campaignId, args.date, args.postId, args.slotIndex);
    },
    [onRowClick, today],
  );

  /**
   * Optimistic reference-video link/unlink — invoked by ReferenceVideoCell
   * (and the picker / viewer underneath it). The cell does the PATCH
   * itself and rolls back on failure; this handler just keeps the local
   * posts array in sync so the row's chip flips instantly. The next
   * poll's response then merges cleanly because the chip fields are
   * exactly what the server would return.
   */
  const handleReferenceVideoChange = useCallback(
    (postId: string, change: ReferenceVideoChange) => {
      setPosts(
        (prev) => applyReferenceVideoChange(prev, postId, change) as ApiPost[],
      );
    },
    [],
  );

  /**
   * Pending-state signal from the cell. Add/remove the post id in a Set
   * that the poll merger reads. We use a ref (mutated synchronously)
   * because a poll resolving in the same microtask as the cell's onChange
   * needs to read the latest pending set, not a stale closure capture
   * (codex-review-pass-2-2).
   */
  const handleReferenceVideoPendingChange = useCallback(
    (postId: string, pending: boolean) => {
      if (pending) {
        pendingRefVideoRef.current.add(postId);
      } else {
        pendingRefVideoRef.current.delete(postId);
      }
    },
    [],
  );

  // ─── Loading / empty ────────────────────────────────────────────────────

  if (isLoading) {
    return (
      <div className="flex h-[40vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  // ─── Render ─────────────────────────────────────────────────────────────

  return (
    <div className="space-y-4">
      {/* View-tab strip (Notion-style) — Active | All.
       *
       * Implemented as a segmented BUTTON GROUP (aria-pressed) instead of a
       * full ARIA tabs pattern. The full tabs pattern would require a paired
       * tabpanel, aria-controls, roving tabIndex, and arrow-key navigation —
       * overkill for a simple visibility toggle that does not own its own
       * content region (the underlying table doesn't swap, it just filters).
       * `aria-pressed` correctly conveys the toggle state to screen readers.
       */}
      <div
        className="inline-flex items-center gap-1 p-1 surface-secondary rounded-lg w-fit"
        role="group"
        aria-label="Planner view"
      >
        {(["active", "all"] as const).map((v) => {
          const isActive = view === v;
          return (
            <button
              key={v}
              type="button"
              aria-pressed={isActive}
              onClick={() => handleViewChange(v)}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60 ${
                isActive
                  ? "bg-[var(--surface)] text-themed shadow-sm"
                  : "text-themed-dim hover:text-themed-muted"
              }`}
            >
              {v === "active" ? "Active" : "All"}
            </button>
          );
        })}
      </div>

      {/* Search bar (Notion-style) */}
      <div className="flex items-center gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-themed-dim" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search posts or brands…"
            aria-label="Search posts or brands"
            className="w-full pl-9 pr-3 py-2 rounded-xl bg-black/5 dark:bg-white/5 border border-themed text-sm text-themed placeholder:text-themed-dim focus:outline-none focus:ring-2 focus:ring-blue-600/40 transition-all"
          />
        </div>
        <div className="text-xs text-themed-dim ml-auto">
          {totalVisiblePosts} posts
        </div>
      </div>

      {/* Search-mode empty state — only when the user is actively searching
          and no rows match. In browse mode we never show this; we always
          render the per-status sections with their own "+ Add" rows so the
          user can quickly fill the planner from any status. */}
      {query.trim() && sections.length === 0 && (
        <GlassCard className="p-12 text-center">
          <Inbox className="w-12 h-12 mx-auto mb-4 text-themed-dim" />
          <p className="text-lg text-themed-muted">
            No posts match your search.
          </p>
        </GlassCard>
      )}

      {/* Status sections */}
      {sections.map((statusGroup) => {
        const expanded = isStatusExpanded(statusGroup.status, deviations);
        const pill = STATUS_PILL_STYLES[statusGroup.status];

        return (
          <section key={statusGroup.status} aria-labelledby={`status-${statusGroup.status}`}>
            {/* Status header — chevron + colored pill + count */}
            <button
              type="button"
              onClick={() => handleToggleStatus(statusGroup.status)}
              className="group w-full flex items-center gap-2 py-2 hover:bg-black/[0.02] dark:hover:bg-white/[0.02] rounded-lg px-1 -mx-1 transition-colors"
              aria-expanded={expanded}
              aria-controls={`status-content-${statusGroup.status}`}
              id={`status-${statusGroup.status}`}
            >
              <motion.span
                animate={{ rotate: expanded ? 90 : 0 }}
                transition={{ type: "spring", stiffness: 400, damping: 25 }}
                className="text-themed-muted"
              >
                <ChevronRight className="w-4 h-4" />
              </motion.span>
              <span
                className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold ${pill.className}`}
              >
                {pill.label}
              </span>
              <span className="text-xs text-themed-dim">
                {statusGroup.totalPosts}{" "}
                {statusGroup.totalPosts === 1 ? "post" : "posts"}
              </span>
              <div className="flex-1 h-px bg-black/5 dark:bg-white/5 ml-2" />
            </button>

            {/* Status content (brand sub-groups + their tables) */}
            <AnimatePresence initial={false}>
              {expanded && (
                <motion.div
                  id={`status-content-${statusGroup.status}`}
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.18, ease: "easeOut" }}
                  className="overflow-hidden"
                >
                  <div className="pl-5 py-2 space-y-4">
                    {statusGroup.isEmpty ? (
                      // Empty section — render the single quiet placeholder
                      // row instead of any brand tables. Per spec: no brand
                      // sub-groups in the empty case.
                      <EmptyStatusRow
                        status={statusGroup.status}
                        variant="empty"
                        onAdd={() => handleAddToStatus(statusGroup.status)}
                      />
                    ) : (
                      <>
                        {statusGroup.brandGroups.map((brand) => (
                          <BrandTable
                            key={brand.key}
                            status={statusGroup.status}
                            brand={brand}
                            expanded={isBrandExpanded(
                              statusGroup.status,
                              brand.key,
                              deviations,
                            )}
                            onToggle={() =>
                              handleToggleBrand(statusGroup.status, brand.key)
                            }
                            onRowClick={handleRowClick}
                            onNewInBrand={handleNewInBrand}
                            onStatusChange={handleStatusChange}
                            pendingStatus={pendingStatus}
                            onReferenceVideoChange={handleReferenceVideoChange}
                            onReferenceVideoPendingChange={
                              handleReferenceVideoPendingChange
                            }
                          />
                        ))}
                        {/* Per-section quick-add footer — always present
                            under the last brand table so a user can add a
                            post to this status without scrolling. */}
                        <EmptyStatusRow
                          status={statusGroup.status}
                          variant="footer"
                          onAdd={() => handleAddToStatus(statusGroup.status)}
                        />
                      </>
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </section>
        );
      })}
    </div>
  );
}

// ─── BrandTable (one brand sub-group with its own table) ────────────────────

interface BrandTableProps {
  status: PostStatus;
  brand: BrandGroup;
  expanded: boolean;
  onToggle: () => void;
  onRowClick: (post: ApiPost) => void;
  onNewInBrand: (campaignId: string) => void;
  onStatusChange: (postId: string, next: PostStatus) => void;
  pendingStatus: ReadonlyMap<string, PostStatus>;
  onReferenceVideoChange: (postId: string, change: ReferenceVideoChange) => void;
  onReferenceVideoPendingChange: (postId: string, pending: boolean) => void;
}

function BrandTable({
  brand,
  expanded,
  onToggle,
  onRowClick,
  onNewInBrand,
  onStatusChange,
  pendingStatus,
  onReferenceVideoChange,
  onReferenceVideoPendingChange,
}: BrandTableProps) {
  // Resolve a campaignId to pre-fill on "+ New page".
  //   - Single campaign in this brand group → seed that campaign.
  //   - Multiple campaigns (brand-merged group) → leave EMPTY so the slideout
  //     forces an explicit campaign pick. Picking the first post's campaign
  //     would silently create posts under the wrong campaign for brand groups
  //     that merge multiple programs.
  const seedCampaignId = useMemo(() => {
    const ids = new Set<string>();
    for (const p of brand.posts) {
      if (p.campaignId) ids.add(p.campaignId);
    }
    if (ids.size === 1) {
      const only = ids.values().next().value;
      return typeof only === "string" ? only : "";
    }
    return "";
  }, [brand.posts]);

  return (
    <div>
      {/* Brand pill row */}
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className="group flex items-center gap-2 mb-1.5 hover:bg-black/[0.02] dark:hover:bg-white/[0.02] rounded-md px-1 -mx-1 py-0.5 transition-colors"
      >
        <motion.span
          animate={{ rotate: expanded ? 90 : 0 }}
          transition={{ type: "spring", stiffness: 400, damping: 25 }}
          className="text-themed-dim"
        >
          <ChevronRight className="w-3.5 h-3.5" />
        </motion.span>
        <span
          className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-medium text-themed-muted"
          style={{ backgroundColor: `${brand.color}1A` }}
        >
          <span
            className="w-1.5 h-1.5 rounded-full"
            style={{ backgroundColor: brand.color }}
          />
          {brand.label}
        </span>
        <span className="text-[10px] text-themed-dim">{brand.posts.length}</span>
      </button>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.15, ease: "easeOut" }}
            className="overflow-hidden"
          >
            <div className="border border-themed rounded-xl overflow-hidden surface-card">
              {/* Column headers — one extra column (Reference) inserted
               *  between Platforms and Scheduled. */}
              <div className="grid grid-cols-[28px_minmax(0,3fr)_minmax(80px,1fr)_minmax(72px,90px)_minmax(120px,180px)_minmax(120px,140px)_minmax(60px,80px)] gap-3 px-3 py-1.5 text-[10px] uppercase tracking-wider text-themed-dim border-b border-themed bg-black/[0.02] dark:bg-white/[0.02]">
                <div />
                <div className="flex items-center gap-1">
                  <TypeIcon className="w-3 h-3" />
                  Name
                </div>
                <div className="flex items-center gap-1">
                  <CircleDot className="w-3 h-3" />
                  Status
                </div>
                <div className="flex items-center gap-1">
                  <LinkIcon className="w-3 h-3" />
                  Platforms
                </div>
                <div className="flex items-center gap-1">
                  <VideoIcon className="w-3 h-3" />
                  Reference
                </div>
                <div className="flex items-center gap-1">
                  <CalendarDays className="w-3 h-3" />
                  Scheduled
                </div>
                <div className="flex items-center gap-1 justify-end">
                  <Eye className="w-3 h-3" />
                  Views
                </div>
              </div>

              {/* Rows */}
              {brand.posts.map((post) => (
                <Row
                  key={post.id}
                  post={post as ApiPost}
                  onClick={() => onRowClick(post as ApiPost)}
                  isPending={pendingStatus.has(post.id)}
                  onStatusChange={(next) => onStatusChange(post.id, next)}
                  onReferenceVideoChange={onReferenceVideoChange}
                  onReferenceVideoPendingChange={onReferenceVideoPendingChange}
                />
              ))}

              {/* + New page footer (Notion-style) */}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onNewInBrand(seedCampaignId);
                }}
                className="w-full flex items-center gap-2 px-3 py-2 text-xs text-themed-dim hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-600/5 transition-colors border-t border-themed"
              >
                <Plus className="w-3.5 h-3.5" />
                New page
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

// ─── Row (single post) ─────────────────────────────────────────────────────

interface RowProps {
  readonly post: ApiPost;
  readonly onClick: () => void;
  readonly isPending: boolean;
  readonly onStatusChange: (next: PostStatus) => void;
  readonly onReferenceVideoChange: (
    postId: string,
    change: ReferenceVideoChange,
  ) => void;
  readonly onReferenceVideoPendingChange: (
    postId: string,
    pending: boolean,
  ) => void;
}

function Row({
  post,
  onClick,
  isPending,
  onStatusChange,
  onReferenceVideoChange,
  onReferenceVideoPendingChange,
}: RowProps) {
  // Use coerceStatus so an unknown/new Prisma enum value renders in a sensible
  // bucket instead of silently falling through with a SCHEDULED pill but
  // mismatched `isPublished` semantics.
  const status: PostStatus = coerceStatus(post.status);
  const pill = STATUS_PILL_STYLES[status];
  const platforms = platformsForPost(post as PlannerPost);
  const views = totalViewsForPost(post as PlannerPost);
  const thumb = post.video?.thumbnailUrl ?? null;
  const isPublished = status === "PUBLISHED" || status === "PARTIALLY_PUBLISHED";

  // Adapt this row's reference-video fields into the cell's expected shape.
  // The cell decodes the snapshot defensively, so the unknown `Json` blob
  // passes straight through.
  const refCellPost: ReferenceVideoCellPost = {
    id: post.id,
    referenceVideoType: post.referenceVideoType ?? null,
    referenceVideoId: post.referenceVideoId ?? null,
    referenceVideoSnapshot: post.referenceVideoSnapshot ?? null,
  };

  return (
    <div
      role="row"
      onClick={onClick}
      className="grid grid-cols-[28px_minmax(0,3fr)_minmax(80px,1fr)_minmax(72px,90px)_minmax(120px,180px)_minmax(120px,140px)_minmax(60px,80px)] gap-3 px-3 py-2 text-xs items-center cursor-pointer hover:bg-black/[0.03] dark:hover:bg-white/[0.03] border-b border-themed/40 last:border-b-0 transition-colors"
    >
      {/* Thumbnail */}
      <div className="w-7 h-7 rounded-md overflow-hidden bg-black/5 dark:bg-white/10 flex items-center justify-center shrink-0">
        {thumb ? (
          // Plain <img> intentional — videos are short-lived signed URLs, no
          // benefit from next/image optimization, and we'd otherwise need to
          // whitelist Supabase domains in next.config.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={thumb}
            alt=""
            className="w-full h-full object-cover"
            loading="lazy"
          />
        ) : (
          <ImageIcon className="w-3 h-3 text-themed-dim" />
        )}
      </div>

      {/* Name — real <button> for keyboard a11y. The row container is
        * non-interactive (role="row" without tabIndex) so AT sees the Name
        * cell as the single tabbable action per row. Codex-review-2 fix:
        * removes the button-in-button violation that the original
        * role="button" row had with the picker's <button> trigger. */}
      <div role="cell" className="min-w-0">
        <button
          type="button"
          onClick={(e) => {
            // Row container's onClick already opens the slideout — stop
            // propagation so the slideout opens exactly once per click.
            e.stopPropagation();
            onClick();
          }}
          className="text-left w-full text-themed font-medium truncate focus:outline-none focus-visible:underline focus-visible:decoration-blue-500"
        >
          {firstLine(post.description)}
        </button>
      </div>

      {/* Status pill — Notion-style picker trigger.
       *
       * The wrapping <div> with onClick={stopPropagation} catches the click
       * BEFORE it bubbles to the row's slideout-open handler. The picker
       * itself opens on the inner button's click. Keyboard activation on
       * the row (Enter/Space) still opens the slideout — only mouse clicks
       * on the pill area open the picker.
       */}
      <div
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          // Don't let row's keyboard handler swallow picker activation.
          if (e.key === "Enter" || e.key === " ") {
            e.stopPropagation();
          }
        }}
      >
        <StatusPicker
          current={status}
          onSelect={onStatusChange}
          disabled={isPending}
        >
          <span
            className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-medium ${pill.className} ${
              isPending ? "opacity-60" : ""
            }`}
          >
            {pill.label}
          </span>
        </StatusPicker>
      </div>

      {/* Platforms */}
      <div className="flex items-center gap-1.5">
        {platforms.length === 0 ? (
          <span className="text-themed-dim">—</span>
        ) : (
          platforms.map((p) => <PlatformGlyph key={p} platform={p} />)
        )}
      </div>

      {/* Reference video — opens picker (empty) or viewer (linked).
       *  Same wrapping pattern as the status picker — stop propagation so
       *  the row's slideout-open handler doesn't fire on chip interaction. */}
      <div
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") e.stopPropagation();
        }}
      >
        <ReferenceVideoCell
          post={refCellPost}
          onChange={onReferenceVideoChange}
          onPendingChange={onReferenceVideoPendingChange}
        />
      </div>

      {/* Scheduled date — underlined like a Notion link cell */}
      <div className="text-themed-muted tabular-nums underline decoration-themed/40 underline-offset-2">
        {formatScheduled(post.scheduledAt)}
      </div>

      {/* Views (only for published) */}
      <div className="text-right tabular-nums text-themed-muted">
        {isPublished && views > 0 ? formatViews(views) : <span className="text-themed-dim">—</span>}
      </div>
    </div>
  );
}
