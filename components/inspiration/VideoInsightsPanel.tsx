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
 * Three sections, each OMITTED ENTIRELY (not rendered empty/zeroed) when its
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
 *      follower count, platform, and a "View on <Platform>" link to the
 *      ORIGINAL post. Owner, 2026-09-01, verbatim: "on inspriatoin posts
 *      there should be a link to the actual post on the social media
 *      platform". This does NOT undo the earlier "there shouldn't be a button
 *      to do that" ruling recorded in VideoPreviewSlideout.tsx's module doc —
 *      the two coexist: that one bans making people LEAVE to watch, this one
 *      asks for a citation beside a working player. Keep it a secondary text
 *      link; the blue "Add to Auto Poster" stays the primary action. The URL
 *      arrives on the insights payload already validated by
 *      `safeExternalHref`, so `postUrl === null` means "no usable link" and
 *      the row is omitted entirely rather than rendered dead.
 *
 * This panel NO LONGER renders the transcript. It used to, as a fourth
 * section, and that was the wrong home for it: this panel lives in the narrow
 * RIGHT column of a two-column slide-out, which gave a script ~400px of prose
 * measure inside a short scroll box. The owner called it cramped on both
 * slide-outs. Prose is the one thing here that wants width, so the transcript
 * moved OUT to `VideoTranscriptSection`, rendered full-width beneath both
 * columns — a child of this column could never span its parent's sibling.
 *
 * What remains is the `onTranscript` callback: this panel is already the one
 * thing fetching `/api/inspiration/video/[id]/insights`, whose payload carries
 * the stored transcript, so it hands that text UP to the slide-out rather than
 * making the parent issue a second request for data already in flight.
 */
import { useEffect, useRef, useState } from "react";
import {
  Eye,
  Heart,
  MessageCircle,
  Flame,
  TrendingUp,
  Hash,
  Calendar,
  Users,
  Instagram,
  Youtube,
  ExternalLink,
} from "lucide-react";
import { TikTokIcon } from "@/components/ui/PlatformIcon";
import { ErrorRetry } from "./ErrorRetry";
import { formatCompact } from "./format";
import type {
  VideoInsightsSource,
  VideoInsights,
} from "@/lib/inspiration/video-insights";
import { formatHandle } from "@/lib/platform-display";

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
   * Called with the stored transcript from the insights payload once it
   * resolves — `null` when the video has none, or when the fetch failed.
   *
   * This exists so the slide-out can render the script FULL-WIDTH beneath both
   * columns (see VideoTranscriptSection) without issuing its own request: the
   * insights payload already carries the text, and this panel is already
   * fetching it. It is a data hand-off, not a rendering hook — this panel draws
   * no transcript of its own.
   *
   * Callers must keep the identity of this callback stable (useCallback) or
   * memoize on their side; it is invoked from the fetch effect.
   */
  readonly onTranscript?: (transcript: string | null) => void;
  /**
   * FALSE ⇒ the two AUDIENCE-FACING sections (Performance, Why it's trending)
   * are not rendered. Post details, the caption and the hashtags still are.
   *
   * Defaults to TRUE so every creator-side consumer is untouched by
   * construction; only the editor's job slide-out
   * (`components/editor/EditorMarketplaceBoard.tsx`) opts out. Owner, verbatim:
   * *"why si the reference video performance here, it doesnt matter for the
   * editor"* — how many views the reference got changes nothing about the cut,
   * while the caption, the hashtags and who posted it are the brief.
   *
   * It is a RENDERING gate, not a fetch gate, and deliberately so: the SAME
   * insights payload carries the caption, the hashtags, the posted date, the
   * creator handle and the stored transcript, all of which the editor keeps.
   * There is no cheaper request to make.
   */
  readonly showPerformance?: boolean;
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

function PlatformGlyph({
  platform,
}: {
  platform: VideoInsightsItem["platform"];
}) {
  if (platform === "TIKTOK") return <TikTokIcon className="h-3.5 w-3.5" />;
  if (platform === "YOUTUBE") return <Youtube className="h-3.5 w-3.5" />;
  return <Instagram className="h-3.5 w-3.5 text-instagram" />;
}

/**
 * Section label — same uppercase/tracked style TrendingFormatCard already uses for "Working now" / "Experimental".
 * Exported (with `StatTile` and its surface) for the coach post slideout's own
 * metrics column (components/org/CreatorPostSlideout.tsx), which sits in
 * `VideoDetailBody`'s `insights` slot and must read as this same panel.
 */
export function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <span className="text-[10px] font-semibold uppercase tracking-wider text-themed-dim">
      {children}
    </span>
  );
}

/** The tile surface `StatTile` paints; shared so a `<dl>` tile can match it exactly. */
export const STAT_TILE_SURFACE = "rounded-lg surface-secondary px-3 py-2";

export function StatTile({
  icon,
  value,
  label,
}: {
  icon: React.ReactNode;
  value: string;
  label: string;
}) {
  return (
    <div className={`flex items-center gap-2 ${STAT_TILE_SURFACE}`}>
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
  onTranscript,
  showPerformance = true,
}: VideoInsightsPanelProps) {
  const [data, setData] = useState<VideoInsights | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Bumped by the retry button — re-runs the effect below without needing a
  // separate fetch function ref.
  const [retryToken, setRetryToken] = useState(0);

  // Held in a ref, deliberately: putting `onTranscript` in the effect's
  // dependency array would re-issue the insights FETCH every time a parent
  // re-rendered with a fresh closure. The ref keeps the latest callback
  // reachable without making it a fetch trigger.
  const onTranscriptRef = useRef(onTranscript);
  useEffect(() => {
    onTranscriptRef.current = onTranscript;
  }, [onTranscript]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setData(null);
    // Clear any previous video's script the moment the item changes, so the
    // slide-out can never show video A's transcript beside video B.
    onTranscriptRef.current?.(null);
    (async () => {
      try {
        const res = await fetch(
          `/api/inspiration/video/${encodeURIComponent(item.id)}/insights?source=${item.source}`,
        );
        if (!res.ok) throw new Error("Couldn't load video details");
        const json = (await res.json()) as VideoInsights;
        if (!cancelled) {
          setData(json);
          // Hand the stored script up for full-width display. Empty/whitespace
          // is reported as null so a caller never renders an empty box.
          const text =
            typeof json.transcript === "string" && json.transcript.trim()
              ? json.transcript
              : null;
          onTranscriptRef.current?.(text);
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : "Couldn't load video details",
          );
          onTranscriptRef.current?.(null);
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

  const hasWhyTrending =
    showPerformance && (data.engagementRate !== null || data.rank !== null);
  // With the numbers gone, the platform line alone is worth a section: it is
  // the only thing left that says WHERE this reference came from, and a panel
  // that renders nothing at all reads as broken.
  const hasPostDetails =
    !showPerformance ||
    !!data.postUrl ||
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
      {/* Performance numbers — creator only. See `showPerformance`. */}
      {showPerformance && (
      <div className="space-y-2" data-testid="insights-section-performance">
        <SectionLabel>Performance</SectionLabel>
        <div
          className={
            performanceStats.length > 1 ? "grid grid-cols-2 gap-2" : "flex"
          }
        >
          {performanceStats.map((stat) => (
            <div
              key={stat.key}
              className={performanceStats.length > 1 ? undefined : "w-36"}
            >
              <StatTile
                icon={stat.icon}
                value={stat.value}
                label={stat.label}
              />
            </div>
          ))}
        </div>
      </div>
      )}

      {/* Why it's trending — creator only. See `showPerformance`. */}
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
                <span>{formatHandle(data.creatorHandle)}</span>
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
            {/* Link to the ORIGINAL post. Owner, 2026-09-01 — see the module
                doc. Rendered ONLY when the server handed back a usable
                http(s) URL (`safeExternalHref` in video-insights.ts), so a
                row with an empty or junk postUrl gets no dead anchor and no
                empty row. Deliberately a plain text link, not a button: the
                slide-out's "Add to Auto Poster" stays the primary action. */}
            {data.postUrl && (
              <a
                href={data.postUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="insights-post-url"
                className="inline-flex items-center gap-2 text-[var(--link)] hover:underline"
              >
                <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                <span>View on {platformLabel(item.platform)}</span>
              </a>
            )}
            {data.hashtags.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <Hash className="h-3.5 w-3.5 shrink-0 text-themed-dim" />
                {data.hashtags.map((tag) => (
                  <span key={tag} className="text-[var(--link)]">
                    {tag}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* No transcript section here by design — it is handed UP via
          `onTranscript` and rendered full-width by the slide-out. See the
          module doc. */}
    </div>
  );
}
