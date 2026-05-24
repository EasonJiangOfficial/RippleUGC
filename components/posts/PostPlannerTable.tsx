"use client";

/**
 * PostPlannerTable — Notion-style database table for the post planner.
 *
 * Sections are grouped by `creativePhase` (NOT_STARTED -> FILMING ->
 * EDITING -> FEEDBACK -> POSTED), independent of the publishing pipeline
 * `status` (which still drives the worker). Status is shown as a small
 * secondary badge on each row so creators see worker-side state at a
 * glance.
 *
 * Wiring:
 *   - Fetches `/api/posts` + `/api/campaigns`.
 *   - Polls every 15s.
 *   - Listens for `ripple:planner-refresh` window events.
 *   - Row click -> `onRowClick(campaignId, scheduledDate, postId)`, the
 *     existing slideout signature.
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
  Layers,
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
  applyOptimisticPhase,
  mergeWithPending,
  rollbackPhase,
  toastMessageForError,
} from "@/lib/planner/creative-phase-picker";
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
  type PhaseGroup,
  type BrandGroup,
  type PostStatus,
} from "@/lib/planner/grouping";
import {
  PHASE_PILL_STYLES,
  coerceCreativePhase,
  type CreativePhase,
} from "@/lib/planner/creative-phase";
import { EmptyStatusRow } from "@/components/posts/EmptyStatusRow";
import {
  isPhaseExpanded,
  isBrandExpanded,
  readDeviationSet,
  writeDeviationSet,
  togglePhaseKey,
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
import {
  buildOptimisticDraft,
  makeTempDraftId,
  reconcileOptimisticDraft,
  rollbackOptimisticDraft,
  type OptimisticPost,
} from "@/lib/planner/draft-row";
import {
  buildPlaceholderRows,
  isPlaceholderRow,
  PLACEHOLDER_LOOKAHEAD_DAYS,
} from "@/lib/planner/placeholder-rows";

export interface PostPlannerTableProps {
  onRowClick: (
    campaignId: string,
    date: string,
    postId?: string,
    slotIndex?: number,
  ) => void;
  refreshKey?: number;
}

interface ApiCampaign {
  id: string;
  name: string;
  color: string | null;
  brandId: string | null;
  brand?: { id: string; brandName: string | null } | null;
  /**
   * Daily video target — drives placeholder-row generation for the
   * NOT_STARTED section. The API already returns this field from GET
   * /api/campaigns (it's a column on the Campaign model). Defaults to 0
   * defensively so older clients without the field don't crash, but real
   * data always carries the value.
   */
  dailyVideos?: number;
}

interface ApiTarget {
  viewCount: number | null;
  connectedAccount: { platform: string } | null;
}

interface ApiPost {
  id: string;
  status: string;
  /** Server-default NOT_STARTED — see prisma/schema.prisma CreativePhase. */
  creativePhase: string;
  description: string | null;
  scheduledAt: string;
  campaignId: string | null;
  video?: { id: string; filename: string; thumbnailUrl: string | null } | null;
  targets?: ApiTarget[];
  referenceVideoType?: "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO" | null;
  referenceVideoId?: string | null;
  referenceVideoSnapshot?: unknown;
}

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

export function PostPlannerTable({
  onRowClick,
  refreshKey,
}: PostPlannerTableProps) {
  const toast = useToast();
  const [campaigns, setCampaigns] = useState<ApiCampaign[]>([]);
  const [posts, setPosts] = useState<ApiPost[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [pendingPhase, setPendingPhase] = useState<
    ReadonlyMap<string, CreativePhase>
  >(() => new Map());
  const pendingPhaseRef = useRef<ReadonlyMap<string, CreativePhase>>(new Map());
  const pendingRefVideoRef = useRef<Set<string>>(new Set());

  /**
   * Optimistic-draft temp ids currently waiting on POST /api/posts/draft.
   * fetchData() preserves these rows verbatim across polling refreshes so
   * a poll resolving mid-flight doesn't drop the placeholder before the
   * server response lands. Each createDraftPost() call adds its tempId
   * here on optimistic insert, removes it on either reconcile or rollback.
   * Stored as a ref so the polling closure reads the LATEST value.
   */
  const pendingDraftRef = useRef<Set<string>>(new Set());

  /**
   * Set of currently-in-flight + Add clicks (per-campaign or "global"
   * for unbound + Add). Used to disable re-clicking the same button
   * while its draft is being created — prevents double-clicks from
   * minting two draft rows when the user impatiently re-clicks.
   */
  const [pendingAdds, setPendingAdds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [view, setView] = useState<PlannerView>(DEFAULT_VIEW);
  const [deviations, setDeviations] = useState<Set<string>>(() => new Set());
  const [today, setToday] = useState<string>(() => format(new Date(), "yyyy-MM-dd"));
  const prevRefreshKey = useRef(refreshKey);

  const setPendingPhaseSafe = useCallback(
    (
      updater: (
        prev: ReadonlyMap<string, CreativePhase>,
      ) => ReadonlyMap<string, CreativePhase>,
    ) => {
      const next = updater(pendingPhaseRef.current);
      pendingPhaseRef.current = next;
      setPendingPhase(next);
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
      if (mySeq !== fetchSeq.current) return;
      setCampaigns(campaignsData);
      setPosts((prev) => {
        const phaseMerged = mergeWithPending(
          postsData,
          prev,
          pendingPhaseRef.current,
        );
        const refMerged = mergeReferenceVideoWithPending(
          phaseMerged,
          prev,
          pendingRefVideoRef.current,
        ) as ApiPost[];
        // Re-attach any optimistic temp drafts that are still in flight
        // (POST /api/posts/draft hasn't returned yet). Without this, a
        // poll resolving between the optimistic setPosts and the fetch
        // response would silently drop the placeholder. The reconcile
        // step still runs on the POST response, swapping temp → real id
        // (or appending if the poll already swept it in).
        if (pendingDraftRef.current.size === 0) return refMerged;
        const tempRows = prev.filter((p) => pendingDraftRef.current.has(p.id));
        if (tempRows.length === 0) return refMerged;
        return [...refMerged, ...tempRows];
      });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn("[planner-table] data fetch failed:", err);
    } finally {
      if (mySeq === fetchSeq.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
    setDeviations(readDeviationSet());
    setView(readView());
  }, [fetchData]);

  useEffect(() => {
    if (prevRefreshKey.current !== refreshKey) {
      prevRefreshKey.current = refreshKey;
      fetchData();
    }
  }, [refreshKey, fetchData]);

  useEffect(() => {
    const id = setInterval(() => fetchData(), 15_000);
    return () => clearInterval(id);
  }, [fetchData]);

  useEffect(() => {
    const handler = () => fetchData();
    window.addEventListener("ripple:planner-refresh", handler);
    return () => window.removeEventListener("ripple:planner-refresh", handler);
  }, [fetchData]);

  useEffect(() => {
    const id = setInterval(() => {
      const nowKey = format(new Date(), "yyyy-MM-dd");
      setToday((prev) => (prev === nowKey ? prev : nowKey));
    }, 60_000);
    return () => clearInterval(id);
  }, []);

  const visiblePosts: PlannerPost[] = useMemo(() => {
    return visiblePostsForView(posts as PlannerPost[], view);
  }, [posts, view]);

  /**
   * Augment the visible-posts list with synthetic placeholder rows that
   * represent each campaign's `dailyVideos` quota for upcoming days. The
   * placeholders only land in the NOT_STARTED section (where the helper
   * always emits creativePhase=NOT_STARTED), so other phases see exactly
   * the real rows.
   *
   * Skipped while a search query is active — placeholders aren't searchable
   * content and would clutter the result list.
   */
  const postsWithPlaceholders: PlannerPost[] = useMemo(() => {
    if (query.trim()) return visiblePosts;
    const notStarted = visiblePosts.filter(
      (p) => coerceCreativePhase(p.creativePhase) === "NOT_STARTED",
    );
    const placeholders = buildPlaceholderRows({
      today,
      lookaheadDays: PLACEHOLDER_LOOKAHEAD_DAYS,
      campaigns: campaigns
        .filter((c) => typeof c.dailyVideos === "number" && c.dailyVideos > 0)
        .map((c) => ({ id: c.id, dailyVideos: c.dailyVideos as number })),
      existingNotStarted: notStarted,
    });
    if (placeholders.length === 0) return visiblePosts;
    return [...visiblePosts, ...placeholders];
  }, [visiblePosts, campaigns, today, query]);

  const grouped: PhaseGroup[] = useMemo(() => {
    return groupPosts(postsWithPlaceholders, campaigns as PlannerCampaign[]);
  }, [postsWithPlaceholders, campaigns]);

  const filtered: PhaseGroup[] = useMemo(() => {
    if (!query.trim()) return grouped;
    const out: PhaseGroup[] = [];
    for (const phaseGroup of grouped) {
      const brandGroups: BrandGroup[] = [];
      for (const brand of phaseGroup.brandGroups) {
        const keptPosts = brand.posts.filter((p) =>
          matchesQuery(p, brand.label, query),
        );
        if (keptPosts.length === 0) continue;
        brandGroups.push({ ...brand, posts: keptPosts });
      }
      if (brandGroups.length === 0) continue;
      const totalPosts = brandGroups.reduce((acc, g) => acc + g.posts.length, 0);
      out.push({ phase: phaseGroup.phase, totalPosts, brandGroups });
    }
    return out;
  }, [grouped, query]);

  const totalVisiblePosts = useMemo(
    () => filtered.reduce((acc, g) => acc + g.totalPosts, 0),
    [filtered],
  );

  const sections = useMemo(
    () => buildSections(filtered, view, query),
    [filtered, view, query],
  );

  const handleTogglePhase = useCallback((phase: CreativePhase) => {
    setDeviations((prev) => {
      const next = togglePhaseKey(phase, prev);
      writeDeviationSet(next);
      return next;
    });
  }, []);

  const handleToggleBrand = useCallback(
    (phase: CreativePhase, groupKey: string) => {
      setDeviations((prev) => {
        const next = toggleBrandKey(phase, groupKey, prev);
        writeDeviationSet(next);
        return next;
      });
    },
    [],
  );

  const handleViewChange = useCallback((next: PlannerView) => {
    setView((prev) => {
      if (prev === next) return prev;
      writeView(next);
      return next;
    });
  }, []);

  /**
   * Ref to createDraftPost so handleRowClick can call into it without a
   * forward-reference compile error (createDraftPost is declared later in
   * this component). Reassigned every render to the latest closure.
   */
  const createDraftRef = useRef<
    (
      campaignId: string,
      scheduledAtIso: string,
      slotIndex: number,
    ) => Promise<void>
  >(async () => {});

  /**
   * Monotonic counter for placeholder-row clicks. createDraftPost de-dupes
   * by `${campaignId}:${slotIndex}`; using a fresh slot per click avoids
   * silent debouncing when the user clicks two different placeholders in
   * the same campaign within the in-flight window.
   */
  const placeholderClickCounterRef = useRef(0);

  const handleRowClick = useCallback(
    (post: ApiPost) => {
      // Placeholder rows aren't persisted — clicking one runs the same
      // draft-creation flow as the per-section "+ Add" button so the row
      // becomes a real ScheduledPost. We seed it with the placeholder's
      // campaign + scheduledAt so the user sees the row land on the same
      // day/time they clicked.
      if (isPlaceholderRow(post.id)) {
        const args = deriveSlideoutArgs(post as PlannerPost, today);
        // Per-click counter so clicks across distinct placeholders within
        // the same campaign get unique pendingAdds keys (otherwise the
        // second click would be silently debounced by the
        // `${campaignId}:${slotIndex}` key in createDraftPost). Bumping
        // a ref keeps the counter monotonic for the session — slot index
        // collisions with regular "+ Add" buttons (QUICK_ADD_SLOT=1000)
        // are avoided by starting above 100_000.
        placeholderClickCounterRef.current += 1;
        const slotKey = 100_000 + placeholderClickCounterRef.current;
        void createDraftRef.current(
          args.campaignId,
          post.scheduledAt,
          slotKey,
        );
        return;
      }
      const args = deriveSlideoutArgs(post as PlannerPost, today);
      onRowClick(args.campaignId, args.date, args.postId);
    },
    [onRowClick, today],
  );

  const handlePhaseChange = useCallback(
    async (postId: string, nextPhase: CreativePhase) => {
      // Placeholder rows aren't backed by a real ScheduledPost — a PATCH
      // to /api/posts/placeholder:... would 404. Silently ignore phase
      // changes on placeholders; the user has to click the row first to
      // mint a real draft, after which the phase picker works normally.
      if (isPlaceholderRow(postId)) return;
      const { posts: optimistic, previousPhase } = applyOptimisticPhase(
        posts,
        postId,
        nextPhase,
      );
      if (previousPhase === null) return;

      setPendingPhaseSafe((prev) => {
        const next = new Map(prev);
        next.set(postId, previousPhase);
        return next;
      });
      setPosts(optimistic);

      // Invalidate any in-flight fetches issued BEFORE the mutation. If we
      // didn't bump the sequence here a poll started pre-PATCH could
      // resolve after the PATCH succeeds AND after the pending entry is
      // cleared, clobbering the optimistic phase with the pre-PATCH
      // server value (codex-review on creativePhase merge — P2 race).
      fetchSeq.current += 1;

      try {
        const res = await fetch(`/api/posts/${postId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ creativePhase: nextPhase }),
        });
        if (!res.ok) {
          let body: unknown = null;
          try {
            body = await res.json();
          } catch {
            /* ignore */
          }
          setPosts((prev) => rollbackPhase(prev, postId, previousPhase));
          toast.error(toastMessageForError(body));
        }
      } catch (err) {
        setPosts((prev) => rollbackPhase(prev, postId, previousPhase));
        toast.error(
          err instanceof Error ? err.message : "Network error changing phase",
        );
      } finally {
        setPendingPhaseSafe((prev) => {
          if (!prev.has(postId)) return prev;
          const next = new Map(prev);
          next.delete(postId);
          return next;
        });
        // Bump again on completion so any fetch that was in-flight DURING
        // the mutation is also discarded — fully closes the race window.
        fetchSeq.current += 1;
      }
    },
    [posts, toast, setPendingPhaseSafe],
  );

  /**
   * Create a DRAFT ScheduledPost row IMMEDIATELY (Notion-style "+ Add"):
   *   1. Mint an optimistic placeholder row + insert it into local state
   *      so the table reflects the click without waiting on the network.
   *   2. POST /api/posts/draft. On 201, reconcile temp→real id so the row
   *      is wired to the DB (no duplicate, no flicker).
   *   3. Open the slideout in EDIT mode with the real post id, ready for
   *      optional editing. Closing without changes keeps the row — it's
   *      already in the DB.
   *   4. On error, roll back the optimistic row and toast the user.
   *
   * The two entry points (per-phase "+ Add" footer / placeholder, and
   * per-brand "+ New page") share this exact orchestration so the UX is
   * identical whichever button the user clicks. The optimistic placeholder
   * carries `creativePhase: NOT_STARTED` so it appears in the correct
   * phase section immediately, matching the server-side default applied
   * by POST /api/posts/draft.
   */
  const createDraftPost = useCallback(
    async (
      campaignId: string,
      scheduledAtIso: string,
      slotIndex: number,
    ): Promise<void> => {
      // In-flight guard: a single + Add button is keyed by its
      // (campaignId, slotIndex) so the user can click into different
      // sections in parallel (different keys), but double-clicking the
      // SAME button before the previous draft is created silently
      // de-dupes. Empty campaignId is shared across all per-section
      // adds so the global "Add to status" footer also gets a
      // proper debounce.
      const addKey = `${campaignId}:${slotIndex}`;
      if (pendingAdds.has(addKey)) {
        return;
      }
      setPendingAdds((prev) => {
        const next = new Set(prev);
        next.add(addKey);
        return next;
      });

      const tempId = makeTempDraftId();
      const placeholder = buildOptimisticDraft({
        tempId,
        campaignId,
        scheduledAtIso,
      });

      // 1. Optimistic insert (immutable update — never mutate `posts`).
      //    Also mark this temp id as pending so polling refreshes preserve
      //    the placeholder row instead of dropping it (codex-review-1).
      pendingDraftRef.current.add(tempId);
      setPosts((prev) => [...prev, placeholder as ApiPost]);

      try {
        // 2. Persist the draft. The endpoint applies sensible defaults
        //    (NOT_STARTED creativePhase, empty description, null videoId)
        //    and enforces plan gating + campaign ownership.
        const res = await fetch("/api/posts/draft", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...(campaignId ? { campaignId } : {}),
            scheduledAt: scheduledAtIso,
          }),
        });
        if (!res.ok) {
          // Surface the server's structured message when available so a
          // plan-gated user sees an actionable upgrade prompt instead of
          // a generic "couldn't add row".
          let body: unknown = null;
          try {
            body = await res.json();
          } catch {
            // Tolerate empty / non-JSON bodies.
          }
          pendingDraftRef.current.delete(tempId);
          setPosts((prev) =>
            rollbackOptimisticDraft(prev as OptimisticPost[], tempId) as ApiPost[],
          );
          const serverMessage =
            body &&
            typeof body === "object" &&
            "error" in (body as Record<string, unknown>) &&
            typeof (body as { error: unknown }).error === "string" &&
            (body as { error: string }).error.trim()
              ? (body as { error: string }).error
              : "Couldn't add a draft row.";
          toast.error(serverMessage);
          return;
        }

        const realPost = (await res.json()) as ApiPost;

        // 3. Replace the placeholder with the canonical server row. We
        //    swap-in-place (not append) so the table doesn't reorder
        //    around the user's cursor.
        setPosts((prev) =>
          reconcileOptimisticDraft(
            prev as OptimisticPost[],
            tempId,
            realPost as OptimisticPost,
          ) as ApiPost[],
        );
        // No longer pending — the row now has a real id and won't be
        // touched by the polling preservation pass.
        pendingDraftRef.current.delete(tempId);

        // 4. Open the slideout in EDIT mode with the REAL post id. The
        //    slideout will fetch /api/posts/[id] and pre-load the draft
        //    for the user to fill in. Closing without saving is fine —
        //    the row is already persisted.
        onRowClick(campaignId, scheduledAtIso.slice(0, 10), realPost.id, slotIndex);
      } catch (err) {
        // Network error / unhandled — roll back. Always clean up the
        // pending set so a permanently-failed click doesn't leak a
        // ghost row through subsequent polls.
        pendingDraftRef.current.delete(tempId);
        setPosts((prev) =>
          rollbackOptimisticDraft(prev as OptimisticPost[], tempId) as ApiPost[],
        );
        toast.error(
          err instanceof Error
            ? err.message
            : "Network error — couldn't add a draft row.",
        );
      } finally {
        // Always release the click guard — even on error paths — so the
        // user can immediately retry the same button.
        setPendingAdds((prev) => {
          if (!prev.has(addKey)) return prev;
          const next = new Set(prev);
          next.delete(addKey);
          return next;
        });
      }
    },
    [onRowClick, toast, pendingAdds],
  );

  // Keep the forward-ref pointer current so handleRowClick's closure can
  // invoke the latest createDraftPost without depending on its identity.
  useEffect(() => {
    createDraftRef.current = createDraftPost;
  }, [createDraftPost]);

  /**
   * "+ New page" inside a brand group → create a draft pre-bound to that
   * campaign, then open the slideout in edit mode.
   */
  const handleNewInBrand = useCallback(
    (campaignId: string) => {
      // Mirrors the legacy create path: today @ 09:00 local. The server
      // applies the same default when scheduledAt is omitted, but passing
      // it explicitly keeps optimistic and canonical rows visually identical.
      const scheduled = new Date();
      scheduled.setHours(9, 0, 0, 0);
      void createDraftPost(campaignId, scheduled.toISOString(), QUICK_ADD_SLOT);
    },
    [createDraftPost],
  );

  /**
   * "Add a post" from a per-phase EmptyStatusRow (empty placeholder OR
   * footer). Delegates the campaign/date/slot shape to the pure
   * `deriveAddPostArgs` helper so both production wiring and the unit
   * tests exercise the SAME function. The new draft row is server-defaulted
   * to NOT_STARTED — the phase the user clicked is informational only,
   * since the slideout doesn't currently accept a phase prefill.
   */
  const handleAddToPhase = useCallback(
    (_phase: CreativePhase) => {
      void _phase; // reserved for future slideout phase prefill support
      const args = deriveAddPostArgs(today);
      const scheduled = new Date(args.date);
      scheduled.setHours(9, 0, 0, 0);
      void createDraftPost(args.campaignId, scheduled.toISOString(), args.slotIndex);
    },
    [createDraftPost, today],
  );

  const handleReferenceVideoChange = useCallback(
    (postId: string, change: ReferenceVideoChange) => {
      setPosts(
        (prev) => applyReferenceVideoChange(prev, postId, change) as ApiPost[],
      );
    },
    [],
  );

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

  if (isLoading) {
    return (
      <div className="flex h-[40vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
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

      {query.trim() && sections.length === 0 && (
        <GlassCard className="p-12 text-center">
          <Inbox className="w-12 h-12 mx-auto mb-4 text-themed-dim" />
          <p className="text-lg text-themed-muted">
            No posts match your search.
          </p>
        </GlassCard>
      )}

      {sections.map((phaseGroup) => {
        const expanded = isPhaseExpanded(phaseGroup.phase, deviations);
        const pill = PHASE_PILL_STYLES[phaseGroup.phase];

        return (
          <section key={phaseGroup.phase} aria-labelledby={`phase-${phaseGroup.phase}`}>
            <button
              type="button"
              onClick={() => handleTogglePhase(phaseGroup.phase)}
              className="group w-full flex items-center gap-2 py-2 hover:bg-black/[0.02] dark:hover:bg-white/[0.02] rounded-lg px-1 -mx-1 transition-colors"
              aria-expanded={expanded}
              aria-controls={`phase-content-${phaseGroup.phase}`}
              id={`phase-${phaseGroup.phase}`}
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
                {phaseGroup.totalPosts}{" "}
                {phaseGroup.totalPosts === 1 ? "post" : "posts"}
              </span>
              <div className="flex-1 h-px bg-black/5 dark:bg-white/5 ml-2" />
            </button>

            <AnimatePresence initial={false}>
              {expanded && (
                <motion.div
                  id={`phase-content-${phaseGroup.phase}`}
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.18, ease: "easeOut" }}
                  className="overflow-hidden"
                >
                  <div className="pl-5 py-2 space-y-4">
                    {phaseGroup.isEmpty ? (
                      <EmptyStatusRow
                        phase={phaseGroup.phase}
                        variant="empty"
                        onAdd={() => handleAddToPhase(phaseGroup.phase)}
                      />
                    ) : (
                      <>
                        {phaseGroup.brandGroups.map((brand) => (
                          <BrandTable
                            key={brand.key}
                            phase={phaseGroup.phase}
                            brand={brand}
                            expanded={isBrandExpanded(
                              phaseGroup.phase,
                              brand.key,
                              deviations,
                            )}
                            onToggle={() =>
                              handleToggleBrand(phaseGroup.phase, brand.key)
                            }
                            onRowClick={handleRowClick}
                            onNewInBrand={handleNewInBrand}
                            onPhaseChange={handlePhaseChange}
                            pendingPhase={pendingPhase}
                            onReferenceVideoChange={handleReferenceVideoChange}
                            onReferenceVideoPendingChange={
                              handleReferenceVideoPendingChange
                            }
                          />
                        ))}
                        <EmptyStatusRow
                          phase={phaseGroup.phase}
                          variant="footer"
                          onAdd={() => handleAddToPhase(phaseGroup.phase)}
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

interface BrandTableProps {
  phase: CreativePhase;
  brand: BrandGroup;
  expanded: boolean;
  onToggle: () => void;
  onRowClick: (post: ApiPost) => void;
  onNewInBrand: (campaignId: string) => void;
  onPhaseChange: (postId: string, next: CreativePhase) => void;
  pendingPhase: ReadonlyMap<string, CreativePhase>;
  onReferenceVideoChange: (postId: string, change: ReferenceVideoChange) => void;
  onReferenceVideoPendingChange: (postId: string, pending: boolean) => void;
}

function BrandTable({
  brand,
  expanded,
  onToggle,
  onRowClick,
  onNewInBrand,
  onPhaseChange,
  pendingPhase,
  onReferenceVideoChange,
  onReferenceVideoPendingChange,
}: BrandTableProps) {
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
            <div className="space-y-2">
              {/* Column headers — match the per-row block grid so labels
                  line up over their cells. The 44px first column aligns
                  with the thumbnail tile inside each block-card. */}
              <div className="grid grid-cols-[44px_minmax(0,3fr)_minmax(80px,1fr)_minmax(76px,90px)_minmax(72px,90px)_minmax(120px,180px)_minmax(120px,140px)_minmax(60px,80px)] gap-3 px-3 py-1 text-[10px] uppercase tracking-wider text-themed-dim">
                <div />
                <div className="flex items-center gap-1">
                  <TypeIcon className="w-3 h-3" />
                  Name
                </div>
                <div className="flex items-center gap-1">
                  <Layers className="w-3 h-3" />
                  Phase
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

              {brand.posts.map((post) => (
                <Row
                  key={post.id}
                  post={post as ApiPost}
                  onClick={() => onRowClick(post as ApiPost)}
                  isPending={pendingPhase.has(post.id)}
                  onPhaseChange={(next) => onPhaseChange(post.id, next)}
                  onReferenceVideoChange={onReferenceVideoChange}
                  onReferenceVideoPendingChange={onReferenceVideoPendingChange}
                  brandColor={brand.color}
                  isPlaceholder={isPlaceholderRow(post.id)}
                />
              ))}

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onNewInBrand(seedCampaignId);
                }}
                className="w-full flex items-center justify-center gap-2 px-3 py-2.5 text-xs text-themed-dim hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-600/5 transition-colors rounded-xl border border-dashed border-themed"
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

interface RowProps {
  readonly post: ApiPost;
  readonly onClick: () => void;
  readonly isPending: boolean;
  readonly onPhaseChange: (next: CreativePhase) => void;
  readonly onReferenceVideoChange: (
    postId: string,
    change: ReferenceVideoChange,
  ) => void;
  readonly onReferenceVideoPendingChange: (
    postId: string,
    pending: boolean,
  ) => void;
  /** Brand color drives the left edge accent on each block-card row. */
  readonly brandColor: string;
  /**
   * Synthetic placeholder row generated from a campaign's dailyVideos
   * quota — not a real ScheduledPost. Renders with a muted, dashed-border
   * card so the user sees it's a slot to fill, not an existing draft.
   */
  readonly isPlaceholder?: boolean;
}

function Row({
  post,
  onClick,
  isPending,
  onPhaseChange,
  onReferenceVideoChange,
  onReferenceVideoPendingChange,
  brandColor,
  isPlaceholder,
}: RowProps) {
  const phase: CreativePhase = coerceCreativePhase(post.creativePhase);
  const phasePill = PHASE_PILL_STYLES[phase];
  const status: PostStatus = coerceStatus(post.status);
  const statusPill = STATUS_PILL_STYLES[status];
  const platforms = platformsForPost(post as PlannerPost);
  const views = totalViewsForPost(post as PlannerPost);
  const thumb = post.video?.thumbnailUrl ?? null;
  const isPublished = status === "PUBLISHED" || status === "PARTIALLY_PUBLISHED";

  const refCellPost: ReferenceVideoCellPost = {
    id: post.id,
    referenceVideoType: post.referenceVideoType ?? null,
    referenceVideoId: post.referenceVideoId ?? null,
    referenceVideoSnapshot: post.referenceVideoSnapshot ?? null,
  };

  // Block-card row visual — restores the pre-Notion-table per-post block
  // look: rounded card, brand-color left border, more padding, soft border,
  // hover:shadow lift. Keeps the same column layout so existing meta cells
  // (Phase, Status, Platforms, Reference, Scheduled, Views) render in place.
  return (
    <div
      role="row"
      data-placeholder={isPlaceholder ? "true" : undefined}
      onClick={onClick}
      className={`group grid grid-cols-[44px_minmax(0,3fr)_minmax(80px,1fr)_minmax(76px,90px)_minmax(72px,90px)_minmax(120px,180px)_minmax(120px,140px)_minmax(60px,80px)] gap-3 px-3 py-3 text-xs items-center cursor-pointer rounded-xl transition-all ${
        isPlaceholder
          ? "border border-dashed border-themed/60 bg-transparent hover:bg-black/[0.02] dark:hover:bg-white/[0.04] opacity-70 hover:opacity-100"
          : "border border-themed bg-white dark:bg-white/[0.04] hover:shadow-md hover:bg-black/[0.02] dark:hover:bg-white/[0.07] hover:border-themed"
      }`}
      style={{ borderLeft: `3px ${isPlaceholder ? "dashed" : "solid"} ${brandColor}` }}
    >
      <div className="w-11 h-11 rounded-lg overflow-hidden bg-black/5 dark:bg-white/10 flex items-center justify-center shrink-0">
        {thumb ? (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img
            src={thumb}
            alt=""
            className="w-full h-full object-cover"
            loading="lazy"
          />
        ) : (
          <ImageIcon className="w-4 h-4 text-themed-dim" />
        )}
      </div>

      <div role="cell" className="min-w-0">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onClick();
          }}
          className={`text-left w-full truncate focus:outline-none focus-visible:underline focus-visible:decoration-blue-500 ${
            isPlaceholder ? "text-themed-dim italic" : "text-themed font-medium"
          }`}
        >
          {isPlaceholder ? "Click to fill slot" : firstLine(post.description)}
        </button>
      </div>

      <div
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.stopPropagation();
          }
        }}
      >
        <StatusPicker
          current={phase}
          onSelect={onPhaseChange}
          disabled={isPending || isPlaceholder}
        >
          <span
            className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-medium ${phasePill.className} ${
              isPending || isPlaceholder ? "opacity-60" : ""
            }`}
          >
            {phasePill.label}
          </span>
        </StatusPicker>
      </div>

      <div title={`Publishing status: ${statusPill.label}`}>
        <span
          className={`inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-medium ${statusPill.className}`}
        >
          {statusPill.label}
        </span>
      </div>

      <div className="flex items-center gap-1.5">
        {platforms.length === 0 ? (
          <span className="text-themed-dim">—</span>
        ) : (
          platforms.map((p) => <PlatformGlyph key={p} platform={p} />)
        )}
      </div>

      <div
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") e.stopPropagation();
        }}
      >
        {isPlaceholder ? (
          // Placeholder rows aren't backed by a real ScheduledPost — the
          // reference-video PATCH would 404. Show a passive "—" instead so
          // the user clicks the row body to mint a real draft first.
          <span className="text-themed-dim text-xs">—</span>
        ) : (
          <ReferenceVideoCell
            post={refCellPost}
            onChange={onReferenceVideoChange}
            onPendingChange={onReferenceVideoPendingChange}
          />
        )}
      </div>

      <div className="text-themed-muted tabular-nums underline decoration-themed/40 underline-offset-2">
        {formatScheduled(post.scheduledAt)}
      </div>

      <div className="text-right tabular-nums text-themed-muted">
        {isPublished && views > 0 ? formatViews(views) : <span className="text-themed-dim">—</span>}
      </div>
    </div>
  );
}
