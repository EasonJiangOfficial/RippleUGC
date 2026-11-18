"use client";

import { useState, useEffect, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Sparkles,
  Plus,
  Trash2,
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  Instagram,
  Youtube,
  AlertCircle,
  Clock,
  RefreshCw,
} from "lucide-react";
import { Card } from "@/components/shadcn/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Badge } from "@/components/ui/Badge";
import { TikTokIcon } from "@/components/ui/PlatformIcon";
import { InspirationCard } from "./InspirationCard";
import { timeAgo } from "@/lib/relative-time";
import {
  partitionInspirationSourcesByOrigin,
  visibleAccountSlice,
  hiddenAccountCount,
  type InspirationOrigin,
} from "@/lib/inspiration/partition-by-origin";
import { isCampaignSourceScraping } from "@/lib/inspiration/campaign-videos";
import {
  parseInspirationCreatorFilter,
  inspirationSourceMatchesFilter,
} from "@/lib/inspiration/video-creator-filter";
import {
  sortInspirationVideos,
  type InspirationVideoSort,
} from "@/lib/inspiration/video-sort";
import { InspirationGridControls } from "@/components/inspiration/InspirationGridControls";
import { formatHandle } from "@/lib/platform-display";

interface InspirationVideo {
  id: string;
  platformVideoId: string;
  caption: string | null;
  thumbnailUrl: string | null;
  postUrl: string;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: string;
  transcript: string | null;
}

interface InspirationSourceData {
  id: string;
  /** MANUAL = creator-added; CAMPAIGN = auto-synced campaign-mate. Omitted → CAMPAIGN. */
  origin?: InspirationOrigin;
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
  username: string;
  publicCreatorId?: string;
  /** Drives the Same niche filter — matches campaignNicheId when set. */
  popularNicheId?: string | null;
  lastScrapedAt: string | null;
  scrapeError: string | null;
  videos: InspirationVideo[];
}

interface InspirationSectionProps {
  campaignId: string;
  /** When true, uses single-column layout (for slideout panels) */
  compact?: boolean;
  /** When provided, inspiration cards show "Use Transcript" that passes text to parent */
  onUseTranscript?: (transcript: string, videoId: string) => void;
  /** ID of the video whose transcript is currently used — highlights that card */
  usedVideoId?: string | null;
  /**
   * Presentation-only slot for a control that scopes the WHOLE block, rendered
   * as a strip immediately under the "Video Inspiration" header and *inside*
   * the card — visible whether the block is expanded or collapsed.
   *
   * Added for the /inspiration "Tracked competitors" section (owner, 2026-08:
   * "campaign selector should be built into the block"), whose campaign
   * <select> used to float to the right of the section heading, outside this
   * card. It gets its own full-width strip rather than a seat in the header
   * row for three reasons: the header row is itself a single <button>, so a
   * <select> nested in it would be invalid markup that swallows the toggle;
   * a strip wraps instead of crushing at narrow widths; and it keeps the
   * campaign picker visually separate from the add-source row's platform
   * picker + Add button further down, so the block never reads as a bank of
   * competing dropdowns.
   *
   * Undefined for every other caller (campaign detail page, planner slideout),
   * which renders exactly as before.
   */
  headerAccessory?: React.ReactNode;
  /**
   * ⚠️ 2026-08-14 — MAY this caller ADD (and retry) a tracked-competitor
   * source right now? Defaults to `true` so every existing caller is
   * unchanged. `false` withholds the Add form and the per-source retry
   * button ONLY — `onDelete` is governed solely by `readOnly` (impersonation)
   * above, because REMOVING an already-tracked source is never the gated
   * action: the server's DELETE route is session-only, not Pro-gated
   * (app/api/campaigns/[id]/inspiration/[sourceId]/route.ts), and a
   * trial-funded account that tracked a competitor before this gate existed
   * must still be able to see it and remove it. Gate the ACTION, not the VIEW.
   */
  canAddSource?: boolean;
}

function renderSourceChip(
  source: InspirationSourceData,
  opts: {
    scrapingSourceIds: Set<string>;
    deletingSourceId: string | null;
    onDelete?: (id: string) => void;
    retryingSourceId?: string | null;
    /** Re-enqueue an errored source's scrape (renders ONLY on errored chips). */
    onRetry?: (id: string) => void;
  },
) {
  const { scrapingSourceIds, deletingSourceId, onDelete, retryingSourceId, onRetry } =
    opts;
  return (
    <div
      key={source.id}
      className="flex items-center gap-2 surface-secondary border border-themed rounded-full px-3 py-1.5"
    >
      {source.platform === "INSTAGRAM" ? (
        <Instagram className="w-3.5 h-3.5 text-[var(--color-instagram)]" />
      ) : source.platform === "YOUTUBE" ? (
        <Youtube className="w-3.5 h-3.5 text-[var(--color-danger)]" />
      ) : (
        <TikTokIcon className="w-3.5 h-3.5 text-themed" />
      )}
      <span className="text-sm text-themed">{formatHandle(source.username)}</span>
      {scrapingSourceIds.has(source.id) ? (
        <span className="flex items-center gap-1 text-[10px] text-[var(--link)]">
          <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={12} />
          Fetching videos…
        </span>
      ) : source.scrapeError ? (
        <span
          className="flex items-center gap-1 text-[10px] text-[var(--color-danger)] max-w-[12rem]"
          title={source.scrapeError}
        >
          <AlertCircle className="w-3 h-3 shrink-0" />
          <span className="truncate">Couldn&apos;t fetch</span>
        </span>
      ) : (
        <span className="text-[10px] text-themed/40">{source.videos.length} videos</span>
      )}
      {/* Retry — errored chips only (inspiration-fix): re-enqueues the scrape
          via POST .../inspiration/[sourceId]/retry instead of the old
          delete + re-add dance (which burned the 20/hr add cap). */}
      {onRetry && source.scrapeError && !scrapingSourceIds.has(source.id) && (
        <button
          type="button"
          onClick={() => onRetry(source.id)}
          disabled={retryingSourceId === source.id}
          className="text-themed/40 hover:text-[var(--color-primary)] disabled:cursor-not-allowed transition-colors"
          title="Retry fetch"
        >
          {retryingSourceId === source.id ? (
            <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={12} />
          ) : (
            <RefreshCw className="w-3 h-3" />
          )}
        </button>
      )}
      {onDelete && (
        <button
          type="button"
          onClick={() => onDelete(source.id)}
          disabled={deletingSourceId === source.id}
          className="text-themed/40 hover:text-[var(--color-danger)] disabled:cursor-not-allowed transition-colors"
          title="Remove source"
        >
          {deletingSourceId === source.id ? (
            <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={12} />
          ) : (
            <Trash2 className="w-3 h-3" />
          )}
        </button>
      )}
    </div>
  );
}

function renderShowMoreToggle(
  total: number,
  hidden: number,
  showAll: boolean,
  onToggle: () => void,
) {
  if (total <= 5) return null;
  return (
    <button
      type="button"
      onClick={onToggle}
      className="flex items-center gap-1 surface-secondary border border-themed rounded-full px-3 py-1.5 text-xs font-medium text-themed/60 hover:text-themed transition-colors"
      aria-expanded={showAll}
    >
      {showAll ? (
        <>
          <ChevronUp className="w-3 h-3" />
          Show less
        </>
      ) : (
        <>
          <ChevronDown className="w-3 h-3" />
          Show {hidden} more
        </>
      )}
    </button>
  );
}
/**
 * Tri-state edit permission for the mutation controls (add form, per-source
 * trash + retry). FAIL-CLOSED (codex FINAL F5 semantics, previously carried by
 * useRefreshTags): controls render ONLY once a 200 inspiration GET has
 * explicitly confirmed the session is editable.
 *  - "unknown"  → no successful GET yet (pending / failed). Controls HIDDEN.
 *  - "readonly" → a "View as" session: the GET returned { readOnly: true };
 *                 every mutation 403s at the middleware.
 *  - "editable" → a normal session: a 200 response NOT flagged read-only.
 */
type EditState = "unknown" | "readonly" | "editable";

export function InspirationSection({ campaignId, compact = false, onUseTranscript, usedVideoId, headerAccessory, canAddSource = true }: InspirationSectionProps) {
  const [expanded, setExpanded] = useState(true);
  // Read-only "View as" signal — carried on GET /api/campaigns/[id]/inspiration
  // (cookie-presence parity with the middleware's mutation block) now that the
  // user-side tag UI (its previous carrier) is gone.
  const [editState, setEditState] = useState<EditState>("unknown");
  const [sources, setSources] = useState<InspirationSourceData[]>([]);
  /** Campaign niche (own or master) — null when the campaign has none. */
  const [campaignNicheId, setCampaignNicheId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Add source form
  const [newUsername, setNewUsername] = useState("");
  const [newPlatform, setNewPlatform] = useState<
    "INSTAGRAM" | "TIKTOK" | "YOUTUBE"
  >("INSTAGRAM");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  // Scraping state — tracks sources whose videos are still being fetched
  const [scrapingSourceIds, setScrapingSourceIds] = useState<Set<string>>(new Set());
  const [deletingSourceId, setDeletingSourceId] = useState<string | null>(null);
  const [retryingSourceId, setRetryingSourceId] = useState<string | null>(null);

  // Per-section collapse (#191) — manual vs same-campaign lists collapse independently.
  const [showAllManual, setShowAllManual] = useState(false);
  const [showAllCampaign, setShowAllCampaign] = useState(false);
  const VISIBLE_ACCOUNTS = 5;

  // Filter, sort & pagination
  const [filterCreator, setFilterCreator] = useState<string>("all");
  const [sortBy, setSortBy] = useState<InspirationVideoSort>("recent");
  const [currentPage, setCurrentPage] = useState(1);
  const PAGE_SIZE = 5;

  const fetchSources = useCallback(async () => {
    // Defensive: never fetch /api/campaigns//inspiration with an empty id (e.g.
    // the planner slideout before a campaign is picked) — it 404s and surfaces
    // a misleading "Failed to load inspiration sources" / "Network error".
    if (!campaignId) {
      setLoading(false);
      return;
    }
    try {
      const res = await fetch(`/api/campaigns/${campaignId}/inspiration`);
      if (!res.ok) throw new Error("Failed to load inspiration sources");
      const data = await res.json();
      const fresh: InspirationSourceData[] = data.sources;
      setSources(fresh);
      setCampaignNicheId(
        typeof data.campaignNicheId === "string" ? data.campaignNicheId : null,
      );
      // Only an explicit 200 resolves the edit permission (fail closed): a
      // View-as session sends { readOnly: true }; any other genuine 200 is
      // editable. A non-OK / thrown request never reaches here, so the state
      // stays "unknown" → mutation controls hidden.
      setEditState(data.readOnly === true ? "readonly" : "editable");
      // The server's answer replaces the scraping set (see
      // isCampaignSourceScraping). A union with the previous set kept the
      // spinner, and hid Retry, on a source that finished or failed while the
      // tab was hidden and the 4 s poll was paused.
      setScrapingSourceIds(new Set(fresh.filter(isCampaignSourceScraping).map((s) => s.id)));
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [campaignId]);

  useEffect(() => {
    fetchSources();
  }, [fetchSources]);

  // Poll for scraping completion — re-fetch every 4s while any sources are loading.
  // Skipped while the tab is hidden: the visibilitychange effect below re-syncs
  // on return (a stuck "scraping" source otherwise polled a forgotten tab forever).
  useEffect(() => {
    if (scrapingSourceIds.size === 0) return;

    const interval = setInterval(async () => {
      if (document.visibilityState === "hidden") return;
      try {
        const res = await fetch(`/api/campaigns/${campaignId}/inspiration`);
        if (!res.ok) return;
        const data = await res.json();
        const freshSources: InspirationSourceData[] = data.sources;
        setSources(freshSources);
        setCampaignNicheId(
          typeof data.campaignNicheId === "string" ? data.campaignNicheId : null,
        );
        // Keep the edit permission in sync while polling (a View-as session
        // started mid-poll must drop the mutation controls, and vice versa).
        setEditState(data.readOnly === true ? "readonly" : "editable");

        setScrapingSourceIds((prev) => {
          const still = new Set<string>();
          for (const sid of prev) {
            const found = freshSources.find((s) => s.id === sid);
            if (found && isCampaignSourceScraping(found)) still.add(sid);
          }
          return still;
        });
      } catch {
        // Silently retry on next interval
      }
    }, 4000);

    return () => clearInterval(interval);
  }, [scrapingSourceIds, campaignId]);

  // Errored sources don't self-heal via the scraping-poll above: the moment
  // scrapeError is set, isCampaignSourceScraping(s) is false, so that source
  // is excluded from (or dropped out of) scrapingSourceIds and the 4s poll
  // never touches it again (inspiration-fix B, owner report 2026-07-21:
  // "@jordanlifts0 ... 189 videos ... 3h ago" WITH an error banner from an
  // OLD attempt, despite a later successful scrape having already landed
  // server-side). The DB write side already nulls scrapeError atomically
  // with a successful scrape (lib/scrape/refresh-public-creator.ts,
  // lib/popular-creator-sync.ts::syncCreator) — this is the actual
  // display-layer cache: a background process (the daily cron, an
  // admin-triggered rescrape, or a Retry click on a DIFFERENT tab) can fix
  // the DB row while THIS tab's React state keeps showing the stale error,
  // with nothing left to ever re-fetch it. Slow-poll (60s — an errored
  // account isn't as time-sensitive as an in-flight scrape) any source that
  // currently shows an error, so a background fix surfaces on its own.
  const hasErroredSource = sources.some((s) => s.scrapeError);
  useEffect(() => {
    if (!hasErroredSource) return;
    const interval = setInterval(() => {
      if (document.visibilityState !== "hidden") fetchSources();
    }, 60000);
    return () => clearInterval(interval);
  }, [hasErroredSource, fetchSources]);

  // Same staleness class, different trigger: the creator tabs away and comes
  // back later — re-sync immediately on refocus rather than waiting for the
  // next slow-poll tick (and regardless of whether anything is CURRENTLY
  // errored — a background scrape could also have failed while the tab was
  // away, which the poll above wasn't yet running for).
  useEffect(() => {
    if (!campaignId) return;
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") fetchSources();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [campaignId, fetchSources]);

  const handleAddSource = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUsername.trim()) return;
    if (!campaignId) {
      setAddError("Select a UGC deal first.");
      return;
    }

    setAdding(true);
    setAddError(null);

    try {
      const res = await fetch(`/api/campaigns/${campaignId}/inspiration`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: newUsername.trim(), platform: newPlatform }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAddError(typeof data.error === "string" ? data.error : "Failed to add source");
        return;
      }
      setNewUsername("");

      // If the newly added source has no videos yet, mark it as scraping
      const newSource = data.source;
      if (newSource && isCampaignSourceScraping(newSource)) {
        setScrapingSourceIds((prev) => new Set([...prev, newSource.id]));
      }

      // Re-fetch all sources from server to ensure consistency
      await fetchSources();
    } catch {
      setAddError("Network error");
    } finally {
      setAdding(false);
    }
  };

  const handleDeleteSource = async (sourceId: string) => {
    setDeletingSourceId(sourceId);
    try {
      const res = await fetch(
        `/api/campaigns/${campaignId}/inspiration/${sourceId}`,
        { method: "DELETE" }
      );
      if (res.ok) {
        setSources((prev) => prev.filter((s) => s.id !== sourceId));
      }
    } finally {
      setDeletingSourceId(null);
    }
  };

  // Retry an errored source (inspiration-fix): re-enqueues the scrape via the
  // dedicated retry endpoint (no delete + re-add, no 20/hr add-cap burn). On
  // success the server has cleared scrapeError + lastScrapedAt, so mirror that
  // locally and seed the polling loop — the chip flips straight to the blue
  // "Fetching videos…" state until the worker stamps a fresh outcome.
  const handleRetrySource = async (sourceId: string) => {
    setRetryingSourceId(sourceId);
    try {
      const res = await fetch(
        `/api/campaigns/${campaignId}/inspiration/${sourceId}/retry`,
        { method: "POST" },
      );
      if (res.ok) {
        setSources((prev) =>
          prev.map((s) =>
            s.id === sourceId ? { ...s, scrapeError: null, lastScrapedAt: null } : s,
          ),
        );
        setScrapingSourceIds((prev) => new Set([...prev, sourceId]));
      } else {
        // 409 (nothing to retry — a background scrape already recovered it) or
        // 429 (rate-limited): re-sync so the chip reflects the server's truth.
        await fetchSources();
      }
    } catch {
      // Network error — leave the chip as-is; the user can retry again.
    } finally {
      setRetryingSourceId(null);
    }
  };

  // Mutation controls render only on an explicit "editable" confirmation —
  // both "unknown" (pending/failed GET) and "readonly" (View-as) hide them.
  const readOnly = editState !== "editable";

  const allVideos = sources.flatMap((s) =>
    s.videos.map((v) => ({ ...v, platform: s.platform, username: s.username }))
  );

  // Filter by creator scope (all / same-campaign / same-niche / single handle)
  const creatorFilter = parseInspirationCreatorFilter(filterCreator);
  const matchingUsernames = new Set(
    sources
      .filter((s) =>
        inspirationSourceMatchesFilter(s, creatorFilter, campaignNicheId),
      )
      .map((s) => s.username),
  );
  const filteredVideos = sortInspirationVideos(
    allVideos.filter((v) => matchingUsernames.has(v.username)),
    sortBy,
  );

  // Find most recent scrape time across all sources
  const lastUpdated = sources
    .map((s) => s.lastScrapedAt)
    .filter(Boolean)
    .sort()
    .pop();

  const { manual: manualSources, campaign: campaignSources } =
    partitionInspirationSourcesByOrigin(sources);
  const visibleManual = visibleAccountSlice(manualSources, showAllManual, VISIBLE_ACCOUNTS);
  const visibleCampaign = visibleAccountSlice(campaignSources, showAllCampaign, VISIBLE_ACCOUNTS);
  const hiddenManualCount = hiddenAccountCount(manualSources.length, VISIBLE_ACCOUNTS);
  const hiddenCampaignCount = hiddenAccountCount(campaignSources.length, VISIBLE_ACCOUNTS);

  return (
    <Card className="p-0 overflow-hidden">
      {/* Header */}
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        className="w-full flex items-center justify-between p-5 hover:bg-[var(--surface-hover)] transition-colors"
      >
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-themed-dim" />
          <h3 className="text-[15px] font-medium tracking-[-0.011em] text-themed">Video Inspiration</h3>
          {sources.length > 0 && (
            <Badge variant="default" className="ml-2">
              {allVideos.length} videos
            </Badge>
          )}
        </div>
        {expanded ? (
          <ChevronUp className="w-5 h-5 text-themed/50" />
        ) : (
          <ChevronDown className="w-5 h-5 text-themed/50" />
        )}
      </button>

      {/* Block-scope control strip (see headerAccessory). Deliberately OUTSIDE
          the AnimatePresence below: whatever scopes the block must stay
          reachable when the block is collapsed. */}
      {headerAccessory && (
        <div
          data-testid="inspiration-header-accessory"
          className="flex flex-wrap items-center gap-2 border-t border-themed px-5 py-3"
        >
          {headerAccessory}
        </div>
      )}

      <AnimatePresence>
        {expanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden"
          >
            <div className="px-5 pb-5 space-y-4">
              {/* Error banner */}
              {error && (
                <div className="flex items-center gap-2 bg-[color-mix(in_srgb,var(--color-danger)_14%,transparent)] text-[var(--color-danger)] rounded-lg px-3 py-2 text-sm">
                  <AlertCircle className="w-4 h-4 flex-shrink-0" />
                  {error}
                </div>
              )}

              {/* Add Source Form — hidden under a read-only "View as" session:
                  its POST /api/campaigns/[id]/inspiration is mutation-blocked at
                  the middleware, so showing it would be a dead-end live-looking
                  UI (codex FINAL F5). Signal: the inspiration GET's readOnly
                  flag (fail-closed tri-state above). Also hidden when
                  `canAddSource` is false — adding is server-gated on Pro
                  (POST requireSoftwareFeatureUser); an account without it would 403. */}
              {!readOnly && !canAddSource && (
                <p className="text-xs text-themed/50">
                  Adding a tracked competitor needs Pro.{" "}
                  <a
                    href="/pricing"
                    className="text-[var(--color-primary)] hover:text-[var(--color-primary-hover)]"
                  >
                    Upgrade to Pro or Max
                  </a>{" "}
                  to add more. You can still remove what is already tracked below.
                </p>
              )}
              {!readOnly && canAddSource && (
                <>
                  {/* Phones: the username gets its own full-width row, the
                      platform picker and Add sit below it (at 390 the one-row
                      form squeezed the input to "Enter user…"). sm+: one row. */}
                  <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                    <input
                      type="text"
                      value={newUsername}
                      onChange={(e) => setNewUsername(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleAddSource(e as unknown as React.FormEvent);
                        }
                      }}
                      placeholder="Enter username (e.g. @brandname)"
                      className="h-9 min-w-0 flex-1 basis-full sm:basis-0 surface-secondary border border-themed rounded-lg px-3 py-2 text-sm text-themed placeholder:text-themed/40 focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                    />
                    {/* The app's standard dropdown, like the deal pickers
                        above it (owner, 2026-10-29: *"it should look like the
                        other ones across the ui for dropdown"*). */}
                    <Select
                      value={newPlatform}
                      onValueChange={(v) =>
                        setNewPlatform(v as "INSTAGRAM" | "TIKTOK" | "YOUTUBE")
                      }
                    >
                      <SelectTrigger
                        aria-label="Platform"
                        className="w-auto flex-1 shrink-0 gap-1.5 sm:flex-none"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="INSTAGRAM">Instagram</SelectItem>
                        <SelectItem value="TIKTOK">TikTok</SelectItem>
                        {/* YouTube added 2026-09-02 — it has a real data source
                            now (YouTube Data API v3). FACEBOOK is deliberately
                            absent: it still has none. */}
                        <SelectItem value="YOUTUBE">YouTube</SelectItem>
                      </SelectContent>
                    </Select>
                    <button
                      type="button"
                      onClick={handleAddSource}
                      disabled={adding || !newUsername.trim()}
                      className="flex items-center gap-1 bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] disabled:opacity-50 disabled:cursor-not-allowed text-[var(--color-primary-foreground)] px-3 py-2 rounded-lg text-sm font-medium transition-colors"
                    >
                      {adding ? (
                        <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />
                      ) : (
                        <Plus className="w-4 h-4" />
                      )}
                      Add
                    </button>
                  </div>
                  {addError && (
                    <p className="text-xs text-[var(--color-danger)]">{addError}</p>
                  )}
                </>
              )}

              {/* Tracked Creators — manually added only (#190) */}
              {(manualSources.length > 0 || campaignSources.length > 0) && lastUpdated && (
                <div className="flex justify-end">
                  <span className="flex items-center gap-1 text-[10px] text-themed/40">
                    <Clock className="w-3 h-3" />
                    Updated {timeAgo(lastUpdated)}
                  </span>
                </div>
              )}

              <div className="space-y-2">
                {/* ⛔ NOTHING AT ALL WHEN EMPTY (owner, 2026-08-31: *"remove
                    this subtext on the inspiration card"*). The removed line
                    WAS the empty state, so deleting only the sentence would
                    have left a "Tracked Creators" heading standing over blank
                    space - a section that reads as broken rather than as one
                    simply not in use yet. The heading returns with the first
                    tracked creator. */}
                {manualSources.length === 0 ? null : (
                  <div className="flex flex-wrap gap-2">
                    {visibleManual.map((source) =>
                      renderSourceChip(source, {
                        scrapingSourceIds,
                        deletingSourceId,
                        // Read-only "View as": the per-source trash button DELETEs
                        // /api/campaigns/[id]/inspiration/[sourceId], mutation-
                        // blocked at the middleware. Withhold onDelete so the
                        // button never renders (codex FINAL F5) — renderSourceChip
                        // gates the trash on `onDelete &&`. Same for retry (a
                        // POST, equally mutation-blocked).
                        onDelete: readOnly ? undefined : handleDeleteSource,
                        retryingSourceId,
                        // Retry re-triggers a scrape (RapidAPI spend) — same
                        // gate as Add, not the same gate as Delete.
                        onRetry: readOnly || !canAddSource ? undefined : handleRetrySource,
                      }),
                    )}
                    {renderShowMoreToggle(
                      manualSources.length,
                      hiddenManualCount,
                      showAllManual,
                      () => setShowAllManual((v) => !v),
                    )}
                  </div>
                )}
              </div>

              {campaignSources.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs text-themed/50 font-medium uppercase tracking-wider">
                    Same-UGC Deal Creators
                  </p>
                  <p className="text-[10px] text-themed/40">
                    Auto-synced from UGC deal members and admin-assigned popular creators. Managed by sync, not removable here.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {visibleCampaign.map((source) =>
                      renderSourceChip(source, {
                        scrapingSourceIds,
                        deletingSourceId,
                        // Campaign-mates are sync-managed (no delete), but an
                        // errored one is still retryable — same endpoint, same
                        // read-only withholding.
                        retryingSourceId,
                        onRetry: readOnly ? undefined : handleRetrySource,
                      }),
                    )}
                    {renderShowMoreToggle(
                      campaignSources.length,
                      hiddenCampaignCount,
                      showAllCampaign,
                      () => setShowAllCampaign((v) => !v),
                    )}
                  </div>
                </div>
              )}

              {/* Filter & Sort Controls */}
              {allVideos.length > 0 && (
                <InspirationGridControls
                  filterCreator={filterCreator}
                  onFilterCreator={(value) => {
                    setFilterCreator(value);
                    setCurrentPage(1);
                  }}
                  sortBy={sortBy}
                  onSortBy={setSortBy}
                  sources={sources.map((s) => ({
                    id: s.id,
                    username: s.username,
                    videoCount: s.videos.length,
                  }))}
                  campaignNicheId={campaignNicheId}
                />
              )}

              {/* Video Grid */}
              {(() => {
                const totalPages = Math.max(1, Math.ceil(filteredVideos.length / PAGE_SIZE));
                const safePage = Math.min(currentPage, totalPages);
                const paginatedVideos = filteredVideos.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

                return loading ? (
                <div className="flex items-center justify-center py-8">
                  <RippleLoader variant="inline" />
                </div>
              ) : filteredVideos.length > 0 ? (
                <>
                <div className={`grid gap-3 ${compact ? "grid-cols-1" : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3"}`}>
                  {paginatedVideos.map((video) => (
                    <InspirationCard
                      key={video.id}
                      id={video.id}
                      campaignId={campaignId}
                      thumbnailUrl={video.thumbnailUrl}
                      platform={video.platform}
                      viewCount={video.viewCount}
                      likeCount={video.likeCount}
                      commentCount={video.commentCount}
                      postedAt={video.postedAt}
                      caption={video.caption}
                      postUrl={video.postUrl}
                      cachedTranscript={video.transcript}
                      onUseTranscript={onUseTranscript ? (t) => onUseTranscript(t, video.id) : undefined}
                      usedAsInspiration={usedVideoId === video.id}
                    />
                  ))}
                </div>
                {totalPages > 1 && (
                  /* Prev / count / Next, the SAME form <PopularCreatorsSection>
                     uses. This used to render up to 12 numbered `w-8 h-8`
                     buttons in a flex row with no `shrink-0`; at 390px, 41
                     pages' worth of them shrank to 5-10px wide and the digits
                     overflowed their own capsules. `w-8` is a flex BASIS, not
                     a floor. Rather than add shrink-0 and overflow a third
                     pattern onto small screens, this reuses the pager on the
                     same page that was already correct at 390. */
                  <div className="flex items-center justify-center gap-3 pt-2">
                    <button
                      type="button"
                      onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                      disabled={safePage <= 1}
                      aria-label="Previous page"
                      className="shrink-0 rounded-full surface-secondary p-2 text-themed-muted transition-colors hover:bg-[var(--surface-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </button>
                    <span className="text-xs font-medium text-themed-muted tabular-nums">
                      Page {safePage} of {totalPages}
                    </span>
                    <button
                      type="button"
                      onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                      disabled={safePage >= totalPages}
                      aria-label="Next page"
                      className="shrink-0 rounded-full surface-secondary p-2 text-themed-muted transition-colors hover:bg-[var(--surface-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <ChevronRight className="h-4 w-4" />
                    </button>
                  </div>
                )}
                </>
              ) : allVideos.length > 0 ? (
                <div className="text-center py-8 text-themed/40 text-sm">
                  <p>No videos match this filter.</p>
                </div>
              ) : sources.length > 0 ? (
                <div className="text-center py-8 text-themed/40 text-sm">
                  <Sparkles className="w-8 h-8 mx-auto mb-2 opacity-30" />
                  <p>Videos will appear after the next daily refresh.</p>
                </div>
              ) : editState === "readonly" ? (
                /* Read-only (a brand deal the viewer is not in, or View-as):
                   there is no add form above, so do not point at one. */
                <div className="text-center py-8 text-themed/40 text-sm">
                  <Sparkles className="w-8 h-8 mx-auto mb-2 opacity-30" />
                  <p>No tracked creators on this UGC deal yet.</p>
                </div>
              ) : (
                <div className="text-center py-8 text-themed/40 text-sm">
                  <Sparkles className="w-8 h-8 mx-auto mb-2 opacity-30" />
                  <p>Add a competitor&apos;s username above to see their video content for inspiration.</p>
                </div>
              );
              })()}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </Card>
  );
}
