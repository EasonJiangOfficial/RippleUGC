"use client";

/**
 * CreatorVideosCard — the ONE Videos card on both creator twins
 * (`/community/creators/[id]`, `/brand/creators/[id]`).
 *
 * Owner, 2026-10-23: "the section feauturing videos should be combined and I
 * should be able to sort by whatever and see recent posts, I should be able to
 * click on the post and it'll give me a slideout of all the metrics on the post
 * along with a feedback field".
 *
 * It replaces Top videos + Latest Posts on these two pages only; the shared
 * `BrandTopVideos` / `LatestPostsSection` cards and their dashboards are not
 * touched. One 9:16 tile per VIDEO, never one per platform (owner 2026-10-28):
 * the per-creator top-videos routes (contract D) group every copy of a video
 * (lib/org/video-group.ts) and the tile shows each figure's best platform (the
 * max over its copies, never a sum; owner 2026-11-03). Newest first, 12 per page; the UGC deal filter is the first control,
 * then sort and range. Clicking a tile opens {@link CreatorPostSlideout}; the
 * platform pill on the thumbnail is a SEPARATE anchor that opens the
 * representative copy's live post (it is never nested inside the tile button).
 *
 * One home per figure: the video count lives only in the pager ("1–12 of N").
 * No creator email is rendered, even when the brand route sends one.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Film, ImageOff } from "lucide-react";
import {
  CampaignFilterSelect,
  CustomRangePicker,
  SegmentedTabs,
} from "@/components/dashboard/RangeControls";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";
import { ChartEmpty } from "@/app/community/dashboard/charts/chart-kit";
import { PostThumbnail } from "@/components/posts/PostThumbnail";
import { getPlatformVideoUrl, platformDisplayName } from "@/lib/platform-display";
import { formatCompactCount, formatViewCount } from "@/lib/format-views";
import {
  CreatorPostSlideout,
  PlatformMark,
  platformPostHealUrl,
  relativeAgo,
} from "@/components/org/CreatorPostSlideout";
import type {
  CreatorVideosSort,
  DashboardCampaignOption,
  TopVideo,
  TopVideosPage,
  TopVideosRange,
} from "@/lib/community/dashboard-types";

export type CreatorOrgKind = "community" | "brand";

/** 12 per page on this page only; the dashboards keep 5. */
export const CREATOR_VIDEOS_PAGE_SIZE = 12;

export interface CreatorVideosQuery {
  range: TopVideosRange;
  /** YYYY-MM-DD; read only when `range === "custom"`. */
  start?: string;
  end?: string;
  offset: number;
  limit: number;
  sort: CreatorVideosSort;
  /** One UGC deal; undefined = all. */
  campaignId?: string;
}

export type FetchCreatorVideos = (query: CreatorVideosQuery) => Promise<TopVideosPage>;

/**
 * The page fetcher both twins pass in: the per-creator top-videos route of
 * that org kind (contract D). Errors carry the server's message.
 */
export function creatorVideosFetcher(
  orgKind: CreatorOrgKind,
  creatorId: string,
): FetchCreatorVideos {
  return async (q) => {
    const params = new URLSearchParams({
      range: q.range,
      offset: String(q.offset),
      limit: String(q.limit),
      sort: q.sort,
    });
    if (q.range === "custom") {
      if (q.start) params.set("start", q.start);
      if (q.end) params.set("end", q.end);
    }
    if (q.campaignId) params.set("campaignId", q.campaignId);
    const res = await fetch(
      `/api/${orgKind}/creators/${encodeURIComponent(creatorId)}/top-videos?${params.toString()}`,
    );
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      throw new Error(body?.error ?? `HTTP ${res.status}`);
    }
    return (await res.json()) as TopVideosPage;
  };
}

const SORT_OPTIONS: ReadonlyArray<{ value: CreatorVideosSort; label: string }> = [
  { value: "recent", label: "Newest" },
  { value: "views", label: "Views" },
  { value: "likes", label: "Likes" },
  { value: "comments", label: "Comments" },
  { value: "shares", label: "Shares" },
  { value: "saves", label: "Saves" },
];

const RANGE_OPTIONS: ReadonlyArray<{ value: TopVideosRange; label: string }> = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "all", label: "All time" },
  { value: "custom", label: "Custom" },
];

/**
 * The tile's figure: the VIDEO's best platform for the sorted metric (the max
 * over the platforms it went out on, never a sum). The route sends null for shares / saves when no
 * platform of the video reports them (lib/platform-metric-support.ts), and
 * only then the tile reads "—".
 */
function tileMetric(v: TopVideo, sort: CreatorVideosSort): { value: string; unit: string } {
  const key = sort === "recent" ? "views" : sort;
  const n =
    key === "views"
      ? v.views
      : key === "likes"
        ? v.likes
        : key === "comments"
          ? v.comments
          : key === "shares"
            ? v.shares
            : v.saves;
  if (n == null) return { value: "—", unit: key };
  const unit = n === 1 ? key.slice(0, -1) : key;
  return { value: key === "views" ? formatViewCount(n) : formatCompactCount(n), unit };
}

/** Empty for the epoch placeholder legacy rows carry ("56 years ago"). */
function age(iso: string): string {
  return iso.startsWith("1970-01-01") ? "" : relativeAgo(iso);
}

export interface CreatorVideosCardProps {
  creatorId: string;
  orgKind: CreatorOrgKind;
  fetchVideos: FetchCreatorVideos;
  /** UGC deals for the filter; empty hides it. */
  campaignOptions?: readonly DashboardCampaignOption[];
  /** View-as: the slideout drops its feedback composer. */
  readOnly: boolean;
  /** For the slideout's "Sent to <name>'s Discord channel." */
  creatorName?: string | null;
}

interface Query {
  sort: CreatorVideosSort;
  range: TopVideosRange;
  start: string;
  end: string;
  campaignId: string;
  offset: number;
}

export function CreatorVideosCard({
  creatorId,
  orgKind,
  fetchVideos,
  campaignOptions = [],
  readOnly,
  creatorName,
}: CreatorVideosCardProps) {
  const [query, setQuery] = useState<Query>({
    sort: "recent",
    range: "all",
    start: "",
    end: "",
    campaignId: "",
    offset: 0,
  });
  const [page, setPage] = useState<TopVideosPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const requestId = useRef(0);

  const customPending = query.range === "custom" && !(query.start && query.end);

  /** A filter change always returns to page 1. */
  const setFilter = useCallback(
    <K extends Exclude<keyof Query, "offset">>(key: K, value: Query[K]) =>
      setQuery((q) => ({ ...q, [key]: value, offset: 0 })),
    [],
  );

  useEffect(() => {
    if (customPending) return;
    const id = ++requestId.current;
    setLoading(true);
    setError("");
    fetchVideos({
      range: query.range,
      start: query.range === "custom" ? query.start : undefined,
      end: query.range === "custom" ? query.end : undefined,
      offset: query.offset,
      limit: CREATOR_VIDEOS_PAGE_SIZE,
      sort: query.sort,
      campaignId: query.campaignId || undefined,
    })
      .then((p) => {
        if (id === requestId.current) setPage(p);
      })
      .catch((err: unknown) => {
        if (id === requestId.current) {
          setError(err instanceof Error ? err.message : "Couldn't load videos");
        }
      })
      .finally(() => {
        if (id === requestId.current) setLoading(false);
      });
  }, [query, customPending, fetchVideos, attempt]);

  const videos = page?.videos ?? [];
  const total = page?.total ?? 0;
  const hasPrev = query.offset > 0;
  const hasNext = page?.nextOffset != null;

  // The same trigger as the UGC deal filter beside them (shadcn Select, its
  // standard h-9), so the header is one dropdown style, not the app's plus
  // the browser's.
  const selectClass = "gap-1.5 px-2.5";

  // ChartCard's chrome (the `.chart-card` surface, glyph + body-sm title), with
  // a header that WRAPS: ChartCard's header is one non-wrapping row, so at 390
  // six sort tabs plus two selects squeezed the title to "V…".
  return (
    <section className="chart-card flex flex-col p-4 sm:p-5" data-testid="creator-videos-card">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="mr-auto flex min-w-0 items-center gap-2">
          <Film className="h-3.5 w-3.5 shrink-0 text-themed-dim" aria-hidden />
          <h3 className="text-body-sm truncate text-themed">Videos</h3>
        </div>
        {/* The UGC deal comes first (owner 2026-10-28: "sort videos by the UGC
            deal"), uncapped so the chosen deal's name reads in full. */}
        <CampaignFilterSelect
          options={campaignOptions}
          value={query.campaignId}
          onChange={(id) => setFilter("campaignId", id)}
          disabled={customPending}
          ariaLabel="Videos UGC deal filter"
          className="max-w-full max-sm:w-full"
          labelClassName="max-sm:w-full"
        />
        {/* Phones get the sort as one select; six tabs do not fit.
            Sort and range then split the row under the deal in two halves. */}
        <div className="flex-1 sm:hidden">
          <Select
            value={query.sort}
            disabled={customPending}
            onValueChange={(v) => setFilter("sort", v as CreatorVideosSort)}
          >
            <SelectTrigger aria-label="Videos sort" className={`${selectClass} w-full`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SORT_OPTIONS.map((s) => (
                <SelectItem key={s.value} value={s.value}>
                  {s.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="hidden sm:block">
          <SegmentedTabs
            options={SORT_OPTIONS}
            value={query.sort}
            onChange={(s) => setFilter("sort", s)}
            ariaLabel="Videos sort"
            disabled={customPending}
            disableButtons
          />
        </div>
        <div className="flex items-center max-sm:flex-1">
          <Select
            value={query.range}
            onValueChange={(v) => setFilter("range", v as TopVideosRange)}
          >
            <SelectTrigger
              aria-label="Videos range"
              className={`${selectClass} w-auto max-sm:w-full`}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {RANGE_OPTIONS.map((r) => (
                <SelectItem key={r.value} value={r.value}>
                  {r.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {query.range === "custom" && (
        <div className="mb-4">
          <CustomRangePicker
            start={query.start}
            end={query.end}
            onStart={(v) => setFilter("start", v)}
            onEnd={(v) => setFilter("end", v)}
            startAriaLabel="Videos range start"
            endAriaLabel="Videos range end"
          />
        </div>
      )}

      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 py-1">
          <p className="text-body-sm text-themed-muted">{error}</p>
          <button
            type="button"
            onClick={() => setAttempt((n) => n + 1)}
            className="rounded-md surface-secondary px-3 py-1.5 text-control text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)]"
          >
            Retry
          </button>
        </div>
      ) : customPending ? (
        <ChartEmpty icon={Film} message="Choose a date range" />
      ) : page === null ? (
        <ul
          aria-busy="true"
          aria-label="Loading videos"
          className="grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6"
        >
          {Array.from({ length: 6 }, (_, i) => (
            <li key={i}>
              <div className="aspect-[9/16] w-full animate-pulse rounded-lg surface-secondary" />
              <div className="mt-2 h-3 w-2/3 animate-pulse rounded-sm surface-secondary" />
            </li>
          ))}
        </ul>
      ) : videos.length === 0 ? (
        <ChartEmpty
          icon={Film}
          message={
            query.range !== "all"
              ? "No videos in this range"
              : query.campaignId
                ? "No videos on this UGC deal"
                : "No videos yet"
          }
        />
      ) : (
        <>
          <ul
            aria-busy={loading || undefined}
            className={`grid grid-cols-3 gap-3 transition-opacity duration-state ease-state sm:grid-cols-4 lg:grid-cols-6 ${
              loading ? "opacity-60" : ""
            }`}
          >
            {videos.map((v) => (
              <VideoTile key={v.postId} video={v} sort={query.sort} onOpen={setOpenId} />
            ))}
          </ul>
          {(hasPrev || hasNext) && (
            <div className="mt-4 flex items-center justify-center gap-3">
              <button
                type="button"
                onClick={() =>
                  setQuery((q) => ({
                    ...q,
                    offset: Math.max(0, q.offset - CREATOR_VIDEOS_PAGE_SIZE),
                  }))
                }
                disabled={loading || !hasPrev}
                className="rounded-lg surface-secondary px-3 py-1.5 text-control text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] disabled:opacity-60"
              >
                Prev
              </button>
              <span aria-label="Videos page" className="text-xs tabular-nums text-themed-dim">
                {query.offset + 1}–{query.offset + videos.length} of {total}
              </span>
              <button
                type="button"
                onClick={() => {
                  const next = page?.nextOffset;
                  if (next != null) setQuery((q) => ({ ...q, offset: next }));
                }}
                disabled={loading || !hasNext}
                className="rounded-lg surface-secondary px-3 py-1.5 text-control text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] disabled:opacity-60"
              >
                Next
              </button>
            </div>
          )}
        </>
      )}

      <CreatorPostSlideout
        creatorId={creatorId}
        orgKind={orgKind}
        postId={openId}
        pageIds={videos.map((v) => v.postId)}
        onNavigate={setOpenId}
        onClose={() => setOpenId(null)}
        readOnly={readOnly}
        creatorName={creatorName}
      />
    </section>
  );
}

function VideoTile({
  video,
  sort,
  onOpen,
}: {
  video: TopVideo;
  sort: CreatorVideosSort;
  onOpen: (postId: string) => void;
}) {
  const metric = tileMetric(video, sort);
  const when = age(video.postedAt);
  const title = video.caption?.trim() || "Video";
  const platforms = video.platforms?.length ? video.platforms : [video.platform];
  const liveUrl = getPlatformVideoUrl(
    video.platform,
    video.platformPostId,
    video.username ?? "",
    video.permalinkUrl,
  );
  const glyphs = platforms.map((p) => <PlatformMark key={p} platform={p} className="h-3 w-3" />);
  const pill =
    "absolute left-1.5 top-1.5 z-[2] inline-flex items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--surface)_92%,transparent)] px-1.5 py-1 shadow-sm";

  return (
    <li className="group relative min-w-0">
      <button
        type="button"
        onClick={() => onOpen(video.postId)}
        aria-label={`${title}, ${metric.value} ${metric.unit}`}
        className="block w-full rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      >
        <div className="relative aspect-[9/16] w-full overflow-hidden rounded-lg border border-themed surface-secondary">
          <PostThumbnail
            src={video.thumbnailUrl}
            healUrl={platformPostHealUrl(video.postId)}
            alt=""
            imgClassName="h-full w-full object-cover transition-opacity duration-state ease-state group-hover:opacity-90"
            fallback={
              <div className="flex h-full w-full items-center justify-center">
                <ImageOff className="h-5 w-5 text-themed-dim" aria-hidden />
              </div>
            }
          />
        </div>
        <div className="mt-1.5 min-w-0 px-0.5">
          <p className="truncate text-label text-themed sm:text-body-sm">
            <span className="nums font-semibold">{metric.value}</span>{" "}
            <span className="text-themed-dim">{metric.unit}</span>
          </p>
          {when && (
            <p className="truncate text-label text-themed-dim" title={new Date(video.postedAt).toLocaleString()}>
              {when}
            </p>
          )}
        </div>
      </button>
      {liveUrl ? (
        <a
          href={liveUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Open on ${platformDisplayName(video.platform)}`}
          className={`${pill} transition-colors duration-state ease-state hover:bg-[var(--surface)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
        >
          {glyphs}
        </a>
      ) : (
        <span className={`${pill} pointer-events-none`}>{glyphs}</span>
      )}
    </li>
  );
}
