"use client";

import { useState, useEffect, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Sparkles,
  Plus,
  Trash2,
  ChevronDown,
  ChevronUp,
  Instagram,
  Loader2,
  AlertCircle,
  Clock,
} from "lucide-react";
import { Card } from "@/components/shadcn/card";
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
  useRefreshTags,
  InspirationSourceTagBadges,
  InspirationSourceTagPicker,
  InspirationTagManager,
  type RefreshTag,
} from "./InspirationSourceTags";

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
  platform: "INSTAGRAM" | "TIKTOK";
  username: string;
  publicCreatorId?: string;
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
}

function renderSourceChip(
  source: InspirationSourceData,
  opts: {
    scrapingSourceIds: Set<string>;
    deletingSourceId: string | null;
    onDelete?: (id: string) => void;
    tagAssignments?: Record<string, RefreshTag[]>;
    availableTags?: RefreshTag[];
    onTagAssignmentChange?: (publicCreatorId: string, next: RefreshTag[]) => void;
    editableTags?: boolean;
  },
) {
  const {
    scrapingSourceIds,
    deletingSourceId,
    onDelete,
    tagAssignments,
    availableTags,
    onTagAssignmentChange,
    editableTags,
  } = opts;
  const assignedTags =
    source.publicCreatorId && tagAssignments
      ? (tagAssignments[source.publicCreatorId] ?? [])
      : [];
  return (
    <div
      key={source.id}
      className="flex items-center gap-2 surface-secondary border border-themed rounded-full px-3 py-1.5"
    >
      {source.platform === "INSTAGRAM" ? (
        <Instagram className="w-3.5 h-3.5 text-blue-400" />
      ) : (
        <TikTokIcon className="w-3.5 h-3.5 text-themed" />
      )}
      <span className="text-sm text-themed">@{source.username}</span>
      {scrapingSourceIds.has(source.id) ? (
        <span className="flex items-center gap-1 text-[10px] text-blue-400">
          <Loader2 className="w-3 h-3 animate-spin" />
          Fetching videos…
        </span>
      ) : source.scrapeError ? (
        <span
          className="flex items-center gap-1 text-[10px] text-red-400 max-w-[12rem]"
          title={source.scrapeError}
        >
          <AlertCircle className="w-3 h-3 shrink-0" />
          <span className="truncate">Couldn&apos;t fetch</span>
        </span>
      ) : (
        <span className="text-[10px] text-themed/40">{source.videos.length} videos</span>
      )}
      <InspirationSourceTagBadges tags={assignedTags} />
      {editableTags &&
        source.publicCreatorId &&
        availableTags &&
        onTagAssignmentChange && (
          <InspirationSourceTagPicker
            publicCreatorId={source.publicCreatorId}
            tags={availableTags}
            assigned={assignedTags}
            onAssignmentChange={onTagAssignmentChange}
          />
        )}
      {onDelete && (
        <button
          type="button"
          onClick={() => onDelete(source.id)}
          disabled={deletingSourceId === source.id}
          className="text-themed/40 hover:text-red-400 disabled:cursor-not-allowed transition-colors"
          title="Remove source"
        >
          {deletingSourceId === source.id ? (
            <Loader2 className="w-3 h-3 animate-spin" />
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
export function InspirationSection({ campaignId, compact = false, onUseTranscript, usedVideoId }: InspirationSectionProps) {
  const {
    tags: refreshTags,
    setTags: setRefreshTags,
    assignments: tagAssignments,
    setAssignments: setTagAssignments,
    // Read-only "View as" session — the tag mutation controls all 403 at the
    // middleware, so hide the create/delete/refresh manager and the per-source
    // assignment picker (P1-GATE2 F7). Assigned-tag BADGES stay visible.
    readOnly: tagsReadOnly,
  } = useRefreshTags(campaignId);

  const handleTagAssignmentChange = useCallback(
    (publicCreatorId: string, next: RefreshTag[]) => {
      setTagAssignments((prev) => ({ ...prev, [publicCreatorId]: next }));
    },
    [setTagAssignments],
  );

  const handleTagDeleted = useCallback(
    (tagId: string) => {
      setTagAssignments((prev) => {
        const next: Record<string, RefreshTag[]> = {};
        for (const [pcId, assigned] of Object.entries(prev)) {
          const filtered = assigned.filter((t) => t.id !== tagId);
          if (filtered.length > 0) next[pcId] = filtered;
        }
        return next;
      });
    },
    [setTagAssignments],
  );

  const [expanded, setExpanded] = useState(true);
  const [sources, setSources] = useState<InspirationSourceData[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Add source form
  const [newUsername, setNewUsername] = useState("");
  const [newPlatform, setNewPlatform] = useState<"INSTAGRAM" | "TIKTOK">("INSTAGRAM");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  // Scraping state — tracks sources whose videos are still being fetched
  const [scrapingSourceIds, setScrapingSourceIds] = useState<Set<string>>(new Set());
  const [deletingSourceId, setDeletingSourceId] = useState<string | null>(null);

  // Per-section collapse (#191) — manual vs same-campaign lists collapse independently.
  const [showAllManual, setShowAllManual] = useState(false);
  const [showAllCampaign, setShowAllCampaign] = useState(false);
  const VISIBLE_ACCOUNTS = 5;

  // Filter, sort & pagination
  const [filterCreator, setFilterCreator] = useState<string>("all");
  const [sortBy, setSortBy] = useState<"recent" | "views">("recent");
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
      // Seed polling from sources still mid-scrape (see isCampaignSourceScraping).
      setScrapingSourceIds((prev) => {
        const next = new Set(prev);
        for (const s of fresh) {
          if (isCampaignSourceScraping(s)) next.add(s.id);
        }
        return next;
      });
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [campaignId]);

  useEffect(() => {
    fetchSources();
  }, [fetchSources]);

  // Poll for scraping completion — re-fetch every 4s while any sources are loading
  useEffect(() => {
    if (scrapingSourceIds.size === 0) return;

    const interval = setInterval(async () => {
      try {
        const res = await fetch(`/api/campaigns/${campaignId}/inspiration`);
        if (!res.ok) return;
        const data = await res.json();
        const freshSources: InspirationSourceData[] = data.sources;
        setSources(freshSources);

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

  const handleAddSource = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUsername.trim()) return;
    if (!campaignId) {
      setAddError("Select a campaign first.");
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

  const allVideos = sources.flatMap((s) =>
    s.videos.map((v) => ({ ...v, platform: s.platform, username: s.username }))
  );

  // Filter by creator
  const filteredVideos =
    filterCreator === "all"
      ? allVideos
      : allVideos.filter((v) => v.username === filterCreator);

  // Sort
  if (sortBy === "views") {
    filteredVideos.sort((a, b) => b.viewCount - a.viewCount);
  } else {
    filteredVideos.sort(
      (a, b) => new Date(b.postedAt).getTime() - new Date(a.postedAt).getTime()
    );
  }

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
        className="w-full flex items-center justify-between p-5 hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
      >
        <div className="flex items-center gap-2">
          <Sparkles className="w-5 h-5 text-amber-400" />
          <h3 className="text-lg font-semibold text-themed">Video Inspiration</h3>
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
                <div className="flex items-center gap-2 bg-red-500/10 text-red-400 rounded-lg px-3 py-2 text-sm">
                  <AlertCircle className="w-4 h-4 flex-shrink-0" />
                  {error}
                </div>
              )}

              {/* Add Source Form — hidden under a read-only "View as" session:
                  its POST /api/campaigns/[id]/inspiration is mutation-blocked at
                  the middleware, so showing it is the same dead-end live-looking
                  UI the tag controls already hide (codex FINAL F5). Same signal
                  (tagsReadOnly) as the tag manager. */}
              {!tagsReadOnly && (
                <>
                  <div className="flex items-center gap-2">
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
                      className="flex-1 surface-secondary border border-themed rounded-lg px-3 py-2 text-sm text-themed placeholder:text-themed/40 focus:outline-none focus:ring-2 focus:ring-blue-600/50"
                    />
                    <select
                      value={newPlatform}
                      onChange={(e) =>
                        setNewPlatform(e.target.value as "INSTAGRAM" | "TIKTOK")
                      }
                      className="surface-secondary border border-themed rounded-lg px-3 py-2 text-sm text-themed focus:outline-none focus:ring-2 focus:ring-blue-600/50"
                    >
                      <option value="INSTAGRAM">Instagram</option>
                      <option value="TIKTOK">TikTok</option>
                    </select>
                    <button
                      type="button"
                      onClick={handleAddSource}
                      disabled={adding || !newUsername.trim()}
                      className="flex items-center gap-1 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 disabled:cursor-not-allowed text-white px-3 py-2 rounded-lg text-sm font-medium transition-colors"
                    >
                      {adding ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Plus className="w-4 h-4" />
                      )}
                      Add
                    </button>
                  </div>
                  {addError && (
                    <p className="text-xs text-red-400">{addError}</p>
                  )}
                </>
              )}

              <InspirationTagManager
                tags={refreshTags}
                onTagsChange={setRefreshTags}
                onAssignmentsPrune={handleTagDeleted}
                readOnly={tagsReadOnly}
              />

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
                <p className="text-xs text-themed/50 font-medium uppercase tracking-wider">
                  Tracked Creators
                </p>
                {manualSources.length === 0 ? (
                  <p className="text-xs text-themed/40">
                    Add a competitor username above — your campaign-mates appear below.
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {visibleManual.map((source) =>
                      renderSourceChip(source, {
                        scrapingSourceIds,
                        deletingSourceId,
                        // Read-only "View as": the per-source trash button DELETEs
                        // /api/campaigns/[id]/inspiration/[sourceId], mutation-
                        // blocked at the middleware. Withhold onDelete so the
                        // button never renders (codex FINAL F5) — renderSourceChip
                        // gates the trash on `onDelete &&`.
                        onDelete: tagsReadOnly ? undefined : handleDeleteSource,
                        tagAssignments,
                        availableTags: refreshTags,
                        onTagAssignmentChange: handleTagAssignmentChange,
                        editableTags: !tagsReadOnly,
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
                    Same-Campaign Creators
                  </p>
                  <p className="text-[10px] text-themed/40">
                    Auto-synced from creators in your campaign — managed by sync, not removable here.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {visibleCampaign.map((source) =>
                      renderSourceChip(source, {
                        scrapingSourceIds,
                        deletingSourceId,
                        tagAssignments,
                        availableTags: refreshTags,
                        editableTags: false,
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
                <div className="flex items-center gap-2 flex-wrap">
                  <select
                    value={filterCreator}
                    onChange={(e) => { setFilterCreator(e.target.value); setCurrentPage(1); }}
                    className="surface-secondary border border-themed rounded-lg px-2.5 py-1.5 text-xs text-themed focus:outline-none focus:ring-2 focus:ring-blue-600/50"
                  >
                    <option value="all">All Creators</option>
                    {sources.map((s) => (
                      <option key={s.id} value={s.username}>
                        @{s.username} ({s.videos.length})
                      </option>
                    ))}
                  </select>
                  <div className="flex items-center surface-secondary border border-themed rounded-lg overflow-hidden">
                    <button
                        type="button"
                      onClick={() => setSortBy("recent")}
                      className={`px-2.5 py-1.5 text-xs font-medium transition-colors ${
                        sortBy === "recent"
                          ? "bg-blue-600 text-white"
                          : "text-themed/60 hover:text-themed"
                      }`}
                    >
                      Most Recent
                    </button>
                    <button
                        type="button"
                      onClick={() => setSortBy("views")}
                      className={`px-2.5 py-1.5 text-xs font-medium transition-colors ${
                        sortBy === "views"
                          ? "bg-blue-600 text-white"
                          : "text-themed/60 hover:text-themed"
                      }`}
                    >
                      Most Viewed
                    </button>
                  </div>
                </div>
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
                  <div className="flex items-center justify-center gap-1.5 pt-2">
                    <button
                        type="button"
                      onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                      disabled={safePage <= 1}
                      className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-themed text-themed-muted hover:text-themed disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                    >
                      Prev
                    </button>
                    {(() => {
                      const MAX_VISIBLE = 10;
                      let start = Math.max(1, safePage - Math.floor(MAX_VISIBLE / 2));
                      let end = start + MAX_VISIBLE - 1;
                      if (end > totalPages) {
                        end = totalPages;
                        start = Math.max(1, end - MAX_VISIBLE + 1);
                      }
                      const pages = Array.from({ length: end - start + 1 }, (_, i) => start + i);

                      return (
                        <>
                          {start > 1 && (
                            <>
                              <button type="button" onClick={() => setCurrentPage(1)} className="w-8 h-8 text-xs font-medium rounded-lg border border-themed text-themed-muted hover:text-themed transition-colors">1</button>
                              {start > 2 && <span className="text-xs text-themed-dim px-1">…</span>}
                            </>
                          )}
                          {pages.map((page) => (
                            <button
                              type="button"
                              key={page}
                              onClick={() => setCurrentPage(page)}
                              className={`w-8 h-8 text-xs font-medium rounded-lg transition-colors ${
                                page === safePage
                                  ? "bg-blue-600 text-white"
                                  : "border border-themed text-themed-muted hover:text-themed"
                              }`}
                            >
                              {page}
                            </button>
                          ))}
                          {end < totalPages && (
                            <>
                              {end < totalPages - 1 && <span className="text-xs text-themed-dim px-1">…</span>}
                              <button type="button" onClick={() => setCurrentPage(totalPages)} className="w-8 h-8 text-xs font-medium rounded-lg border border-themed text-themed-muted hover:text-themed transition-colors">{totalPages}</button>
                            </>
                          )}
                        </>
                      );
                    })()}
                    <button
                        type="button"
                      onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                      disabled={safePage >= totalPages}
                      className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-themed text-themed-muted hover:text-themed disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                    >
                      Next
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
