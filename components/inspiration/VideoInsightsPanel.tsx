"use client";

/**
 * VideoInsightsPanel — the content that fills the space beside the video in
 * VideoPreviewSlideout. Owner's explicit ask, verbatim: "where are the
 * metrics on the side I wanted you to add to the slideout?"
 *
 * Self-contained and additive on purpose: takes only a minimal `item` shape
 * (id/source/platform — see `VideoInsightsItem` below), fetches everything
 * else itself from GET /api/inspiration/video/[id]/insights when it mounts
 * (i.e. when the slide-out opens for that video) — NOT eagerly for every tile
 * in the browse grid, which is why this isn't threaded through
 * PopularCreatorCard/TrendingFormatCard's props. Neither of those cards
 * carries enough data in hand anyway (no commentCount, no transcript, no full
 * caption on at least one of the two card data shapes) — a single fetch here
 * is simpler than widening two card prop shapes for data only ever seen once
 * the slide-out is already open.
 *
 * Rendered by BOTH inspiration slide-outs: VideoPreviewSlideout (Popular
 * Creators / Trending Formats) and AddToPlannerSlideout (Trending Now /
 * InspirationCard) — see AddToPlannerSlideout.tsx's module doc for why the
 * second wiring exists. `item` is typed as `VideoInsightsItem`, a minimal
 * local shape, deliberately NOT `VideoPreviewItem` (VideoPreviewSlideout.tsx):
 * that type's `source` union can't express `"TREND_VIDEO"`, which only
 * AddToPlannerSlideout's items ever carry, and widening VideoPreviewItem
 * itself would be wrong — VideoPreviewSlideout genuinely cannot serve
 * TREND_VIDEO (its play route has no such source). Both callers' item types
 * structurally satisfy `VideoInsightsItem` already, no cast needed.
 *
 * Four sections, each OMITTED ENTIRELY (not rendered empty/zeroed) when its
 * data isn't there — see lib/inspiration/video-insights.ts's module doc for
 * the full per-field availability audit against production:
 *   1. Performance — views, likes, comments, views/hour (the exact
 *      viewsPerHour math behind the "Trending Now" flame figure — see
 *      lib/inspiration/trends.ts's engagementVelocity, reused server-side by
 *      the insights endpoint, never reimplemented here).
 *   2. Why it's trending — engagement rate, rank among the creator's own
 *      videos. No "how fast it's accelerating" field exists anywhere in this
 *      component — it isn't computable for any of the three sources this
 *      panel serves (no metrics-history table backs PublicCreatorVideo or
 *      TrendingFormatExampleVideo, and TrendVideo's history table has samples
 *      for only 0.2% of rows), so there's nothing to omit-when-missing; it's
 *      just never there.
 *   3. Post details — full caption, #hashtags, posted date, creator handle,
 *      follower count, platform.
 *   4. Transcript — bounded, independently scrollable so a long transcript
 *      can't push the other sections (or the whole slide-out) off-screen.
 *      OMITTED when `showTranscript={false}` (see prop doc below) — used by
 *      AddToPlannerSlideout, which has its OWN on-demand transcribe control
 *      and must not stack a second, passive transcript block under it.
 */
import { useEffect, useState } from "react";
import {
  Eye,
  Heart,
  MessageCircle,
  Flame,
  TrendingUp,
  Hash,
  Calendar,
  Users,
  FileText,
  Instagram,
  Youtube,
} from "lucide-react";
import { TikTokIcon } from "@/components/ui/PlatformIcon";
import { normalizeScriptSentences } from "@/lib/planner/script-sentences";
import { ErrorRetry } from "./ErrorRetry";
import { formatCompact } from "./format";
import type { VideoInsightsSource, VideoInsights } from "@/lib/inspiration/video-insights";

/**
 * Minimal shape this panel needs from its caller. Deliberately NOT
 * VideoPreviewItem — see the module doc above for why. Both
 * VideoPreviewSlideout's `renderedItem` and AddToPlannerSlideout's
 * `TrendingItem` (mapped through `trendingThumbType`) structurally satisfy
 * this already.
 */
export interface VideoInsightsItem {
  readonly id: string;
  readonly source: VideoInsightsSource;
  readonly platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
}

interface VideoInsightsPanelProps {
  readonly item: VideoInsightsItem;
  /**
   * Whether to render section 4 (Transcript). Defaults to `true` so
   * VideoPreviewSlideout's existing behavior is unchanged. AddToPlannerSlideout
   * passes `false` — it has its own interactive, on-demand transcribe control
   * (fetches a transcript on click) and stacking this panel's PASSIVE
   * read-only-if-present transcript section underneath it would duplicate the
   * same content in two different widgets on one screen. See
   * AddToPlannerSlideout.tsx's module doc for the full reasoning.
   */
  readonly showTranscript?: boolean;
}

/** Views/hour, abbreviated — identical formatting to TrendingNowSection's flame figure. */
function formatVelocity(v: number): string {
  return `${formatCompact(v)}/hr`;
}

function formatPercent(rate: number): string {
  const pct = rate * 100;
  return `${pct < 10 ? pct.toFixed(2) : pct.toFixed(1)}%`;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function platformLabel(platform: VideoInsightsItem["platform"]): string {
  if (platform === "TIKTOK") return "TikTok";
  if (platform === "YOUTUBE") return "YouTube";
  return "Instagram";
}

function PlatformGlyph({ platform }: { platform: VideoInsightsItem["platform"] }) {
  if (platform === "TIKTOK") return <TikTokIcon className="h-3.5 w-3.5" />;
  if (platform === "YOUTUBE") return <Youtube className="h-3.5 w-3.5" />;
  return <Instagram className="h-3.5 w-3.5 text-instagram" />;
}

/** Section label — same uppercase/tracked style TrendingFormatCard already uses for "Working now" / "Experimental". */
function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <span className="text-[10px] font-semibold uppercase tracking-wider text-themed-dim">
      {children}
    </span>
  );
}

function StatTile({
  icon,
  value,
  label,
}: {
  icon: React.ReactNode;
  value: string;
  label: string;
}) {
  return (
    <div className="flex items-center gap-2 rounded-lg surface-secondary px-3 py-2">
      <span className="text-themed-dim">{icon}</span>
      <div className="min-w-0">
        <div className="truncate text-sm font-semibold tabular-nums text-themed">
          {value}
        </div>
        <div className="truncate text-[10px] text-themed-dim">{label}</div>
      </div>
    </div>
  );
}

export function VideoInsightsPanel({
  item,
  showTranscript = true,
}: VideoInsightsPanelProps) {
  const [data, setData] = useState<VideoInsights | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Bumped by the retry button — re-runs the effect below without needing a
  // separate fetch function ref.
  const [retryToken, setRetryToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setData(null);
    (async () => {
      try {
        const res = await fetch(
          `/api/inspiration/video/${encodeURIComponent(item.id)}/insights?source=${item.source}`,
        );
        if (!res.ok) throw new Error("Couldn't load video details");
        const json = (await res.json()) as VideoInsights;
        if (!cancelled) setData(json);
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : "Couldn't load video details",
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- retryToken is a deliberate re-fetch trigger, not a real dependency
  }, [item.id, item.source, retryToken]);

  if (loading) {
    return (
      <div
        className="space-y-3"
        aria-busy="true"
        data-testid="insights-panel-loading"
      >
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="skeleton-shimmer h-10 w-full rounded-lg surface-secondary"
          />
        ))}
      </div>
    );
  }

  if (error || !data) {
    return (
      <div data-testid="insights-panel-error">
        <ErrorRetry
          message={error ?? "Couldn't load video details"}
          onRetry={() => setRetryToken((n) => n + 1)}
        />
      </div>
    );
  }

  const hasWhyTrending = data.engagementRate !== null || data.rank !== null;
  const hasPostDetails =
    !!data.caption ||
    data.hashtags.length > 0 ||
    !!data.postedAt ||
    !!data.creatorHandle ||
    data.followerCount !== null;

  // Array-driven so the layout can react to HOW MANY stats are actually
  // available: a lone tile in a rigid 2-column grid (a video with only a
  // view count — the rarest but real sparse case) left an empty phantom
  // column beside it that read as broken rather than intentional. Below the
  // 2-tile threshold it renders as a natural-width row instead of a grid.
  const performanceStats: Array<{
    key: string;
    icon: React.ReactNode;
    value: string;
    label: string;
  }> = [
    {
      key: "views",
      icon: <Eye className="h-4 w-4" />,
      value: formatCompact(data.viewCount),
      label: "views",
    },
  ];
  if (data.viewsPerHour !== null) {
    performanceStats.push({
      key: "velocity",
      icon: <Flame className="h-4 w-4" />,
      value: formatVelocity(data.viewsPerHour),
      label: "velocity",
    });
  }
  if (data.likeCount !== null) {
    performanceStats.push({
      key: "likes",
      icon: <Heart className="h-4 w-4" />,
      value: formatCompact(data.likeCount),
      label: "likes",
    });
  }
  if (data.commentCount !== null) {
    performanceStats.push({
      key: "comments",
      icon: <MessageCircle className="h-4 w-4" />,
      value: formatCompact(data.commentCount),
      label: "comments",
    });
  }

  return (
    <div className="space-y-5">
      {/* Performance numbers */}
      <div className="space-y-2" data-testid="insights-section-performance">
        <SectionLabel>Performance</SectionLabel>
        <div
          className={
            performanceStats.length > 1
              ? "grid grid-cols-2 gap-2"
              : "flex"
          }
        >
          {performanceStats.map((stat) => (
            <div
              key={stat.key}
              className={performanceStats.length > 1 ? undefined : "w-36"}
            >
              <StatTile icon={stat.icon} value={stat.value} label={stat.label} />
            </div>
          ))}
        </div>
      </div>

      {/* Why it's trending */}
      {hasWhyTrending && (
        <div
          className="space-y-2 border-t border-themed pt-4"
          data-testid="insights-section-why-trending"
        >
          <SectionLabel>Why it&apos;s trending</SectionLabel>
          <div className="space-y-1.5">
            {data.engagementRate !== null && (
              <div className="flex items-center gap-2 text-xs text-themed-muted">
                <TrendingUp className="h-3.5 w-3.5 shrink-0 text-themed-dim" />
                <span>
                  <span className="font-medium text-themed">
                    {formatPercent(data.engagementRate)}
                  </span>{" "}
                  engagement rate
                </span>
              </div>
            )}
            {data.rank !== null && (
              <div className="flex items-center gap-2 text-xs text-themed-muted">
                <Flame className="h-3.5 w-3.5 shrink-0 text-themed-dim" />
                <span>
                  Ranks{" "}
                  <span className="font-medium text-themed">
                    #{data.rank.position}
                  </span>{" "}
                  of {data.rank.of} by views for this creator
                </span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Post details */}
      {hasPostDetails && (
        <div
          className="space-y-2 border-t border-themed pt-4"
          data-testid="insights-section-post-details"
        >
          <SectionLabel>Post details</SectionLabel>
          <div className="space-y-2 text-xs text-themed-muted">
            <div className="flex items-center gap-2">
              <PlatformGlyph platform={item.platform} />
              <span>{platformLabel(item.platform)}</span>
            </div>
            {data.creatorHandle && (
              <div className="flex items-center gap-2">
                <Users className="h-3.5 w-3.5 shrink-0 text-themed-dim" />
                <span>@{data.creatorHandle}</span>
                {data.followerCount !== null && (
                  <span className="text-themed-dim">
                    · {formatCompact(data.followerCount)} followers
                  </span>
                )}
              </div>
            )}
            {data.postedAt && (
              <div className="flex items-center gap-2">
                <Calendar className="h-3.5 w-3.5 shrink-0 text-themed-dim" />
                <span>{formatDate(data.postedAt)}</span>
              </div>
            )}
            {data.caption && (
              <p className="whitespace-pre-line leading-relaxed text-themed">
                {data.caption}
              </p>
            )}
            {data.hashtags.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <Hash className="h-3.5 w-3.5 shrink-0 text-themed-dim" />
                {data.hashtags.map((tag) => (
                  <span key={tag} className="text-blue-600 dark:text-blue-400">
                    {tag}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Transcript — bounded + independently scrollable so a long
          transcript can't push the sections above (or the whole slide-out)
          off-screen. Same sentence-per-line reflow AddToPlannerSlideout uses
          for its transcript display. Suppressed via `showTranscript={false}`
          on AddToPlannerSlideout, which has its OWN interactive transcribe
          control — see this component's + AddToPlannerSlideout's module docs. */}
      {showTranscript && data.transcript && (
        <div
          className="space-y-2 border-t border-themed pt-4"
          data-testid="insights-section-transcript"
        >
          <div className="flex items-center gap-1.5">
            <FileText className="h-3.5 w-3.5 text-themed-dim" />
            <SectionLabel>Transcript</SectionLabel>
          </div>
          <div
            className="max-h-56 overflow-y-auto rounded-lg border border-themed bg-black/5 p-3 dark:bg-white/5"
            data-testid="insights-transcript-scroll"
          >
            <pre
              data-testid="insights-transcript-text"
              className="whitespace-pre-wrap font-sans text-xs leading-relaxed text-themed-muted"
            >
              {normalizeScriptSentences(data.transcript)}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
