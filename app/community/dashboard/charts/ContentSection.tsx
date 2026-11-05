"use client";

/**
 * Content / Platform — visuals 13–15: top-videos thumbnail grid (13, the hero
 * visual of this band), views-by-platform donut (14), and the view-distribution
 * histogram (15). Thumbnails arrive already routed through the self-heal proxy
 * by the data module (`thumbnailUrl`); null → a themed placeholder.
 *
 * Client-safe: types from `@/lib/community/dashboard-types`, primitives from
 * `./chart-kit`.
 */
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
} from "recharts";
import { useState } from "react";
import type { ReactNode } from "react";
import {
  Film,
  PieChart as PieIcon,
  BarChart3,
  Eye,
  Heart,
  ImageOff,
  Clapperboard,
} from "lucide-react";
import { loadedTerminalThumbPixel } from "@/lib/inspiration/thumbnail-proxy";
import type {
  ContentData,
  TopVideo,
  DashboardPlatform,
} from "@/lib/community/dashboard-types";
import type { DashboardVariant } from "./CampaignsSection";
import { SectionHeading } from "./TrendsSection";
import {
  ChartCard,
  ChartEmpty,
  PLATFORM_COLORS,
  PLATFORM_LABELS,
  axisTick,
  chartTooltipStyle,
  chartTooltipItemStyle,
  chartTooltipLabelStyle,
  fmtCompact,
  fmtIsoDayShort,
  seqColor,
  GRID_STROKE,
  Donut,
} from "./chart-kit";
import type { DonutSlice } from "./chart-kit";
import { formatViewCount } from "@/lib/format-views";


interface ContentSectionProps {
  content: ContentData;
  /** Defaults to `"community"` (back-compatible). `"brand"` adds the
   * videos-per-platform COUNT tile beside the views donut. */
  variant?: DashboardVariant;
  /**
   * Platform-mix-only mode: drop the static top-videos thumbnail grid (the
   * page renders the interactive Top-Videos card full-width instead) and add
   * the videos-per-platform COUNT donut. BOTH leader dashboards set this
   * (brand achieved it via `variant="brand"` first; the community dashboard
   * gained it in the brand-parity pass). The member-facing view omits it and
   * keeps the static grid. Defaults to the brand-variant behavior so existing
   * `variant="brand"` callers are unchanged.
   */
  platformMixOnly?: boolean;
  /**
   * Extra card rendered as the FIRST item in the platform-mix grid, sharing
   * its row instead of sitting in its own section. The creator dashboard
   * uses this for the Earnings-over-time card once its Posting-cadence card
   * is gone (owner: "posting cadence and posting consistency are basically
   * the same thing… get rid of [cadence] on the creator side" — the freed
   * width goes to Earnings, which now shares the platform-mix row with
   * "Views by platform"). Brand/community never set this, so their trio
   * renders byte-identical to before.
   */
  leadCard?: ReactNode;
  /**
   * Stable block keys to omit from the platform-mix row. Omitted cards are
   * not mounted, so leftovers reflow. An empty mix row is not rendered.
   */
  hiddenCards?: ReadonlySet<string> | readonly string[];
}

export function platformMixRowClass(visibleCount: number): string {
  if (visibleCount <= 1) return "grid grid-cols-1 items-start gap-4";
  if (visibleCount === 2 || visibleCount >= 4) {
    return "grid grid-cols-1 items-start gap-4 lg:grid-cols-2";
  }
  return "grid grid-cols-1 items-start gap-4 lg:grid-cols-3";
}

export function ContentSection({
  content,
  variant = "community",
  platformMixOnly,
  leadCard,
  hiddenCards,
}: ContentSectionProps) {
  const {
    topVideos,
    platformViews,
    viewDistribution,
    platformVideos,
    totalVideosDeduped,
  } = content;
  const platformMix = platformMixOnly ?? variant === "brand";

  const totalPlatformViews = platformViews.reduce((s, p) => s + p.views, 0);
  const platformSlices: DonutSlice[] = platformViews
    .filter((p) => p.views > 0)
    .map((p) => ({
      id: p.platform,
      label: PLATFORM_LABELS[p.platform],
      value: p.views,
      color: PLATFORM_COLORS[p.platform],
    }));

  // Videos-COUNT-per-platform donut (brand variant). `platformVideos` is always
  // present on the payload, but only the brand dashboard renders this tile so the
  // community copy/layout stays unchanged.
  const videoSlices: DonutSlice[] = (platformVideos ?? [])
    .filter((p) => p.videos > 0)
    .map((p) => ({
      id: p.platform,
      label: PLATFORM_LABELS[p.platform],
      value: p.videos,
      color: PLATFORM_COLORS[p.platform],
    }));

  const histData = viewDistribution.map((b, i) => ({ ...b, i }));
  const histEmpty = viewDistribution.every((b) => b.count === 0);
  const hidden = hiddenCards instanceof Set
    ? hiddenCards
    : new Set(hiddenCards ?? []);
  const showViewsDonut = !hidden.has("viewsByPlatform");
  const showVideosDonut = platformMix && !hidden.has("videosByPlatform");
  const showDist = !hidden.has("viewDistribution");
  const trioCardCount =
    Number(Boolean(leadCard)) +
    Number(showViewsDonut) +
    Number(showVideosDonut) +
    Number(showDist);
  if (trioCardCount === 0 && platformMix) {
    return null;
  }

  return (
    <section className="space-y-5">
      {/* The brand variant moved the Top-Videos card out of this band (it
          renders full-width further down the page), so its heading drops the
          stale "Top performers" half; the community heading is unchanged. */}
      <SectionHeading
        eyebrow="Content"
        title={
          leadCard
            ? "Earnings & platform mix"
            : platformMix
              ? "Platform mix"
              : "Top performers & platform mix"
        }
      />

      {/* (13) Top videos thumbnail grid — hero of this band on the COMMUNITY
          dashboard. The BRAND dashboard renders its interactive Top-Videos card
          (app/brand/dashboard/BrandTopVideosSection) side-by-side with Top
          Creators on the page itself, so the brand variant skips this card. */}
      {!platformMix && !hidden.has("topVideos") && (
        <ChartCard
          title="Top videos"
          subtitle="Most-viewed posts across the community"
          icon={Film}
          accent="var(--chart-8)"
          height="auto"
          delay={0.05}
          cardKey="topVideos"
        >
          {topVideos.length === 0 ? (
            <ChartEmpty
              icon={Film}
              message="No videos yet"
              hint="Top posts surface here as members' content syncs."
            />
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-3">
              {topVideos.map((v) => (
                <TopVideoCard key={v.platformPostId} video={v} />
              ))}
            </div>
          )}
        </ChartCard>
      )}

      {trioCardCount > 0 && (
      <div
        data-testid="platform-mix-row"
        className={platformMixRowClass(trioCardCount)}
      >
        {/* Lead card (creator only) — Earnings over time, sharing the
            platform-mix row now that the creator dashboard has no
            Posting-cadence card to pair it with. */}
        {leadCard}

        {/* (14) Views by platform donut. */}
        {showViewsDonut && (
        <ChartCard
          title="Views by platform"
          subtitle="Share of total views"
          icon={PieIcon}
          accent="var(--chart-views)"
          height={280}
          delay={0.1}
          cardKey="viewsByPlatform"
        >
          {platformSlices.length === 0 ? (
            <ChartEmpty
              icon={PieIcon}
              message="No views to split yet"
              hint="This splits total views by platform. It fills in once members' posts have views."
            />
          ) : (
            <Donut
              slices={platformSlices}
              centerValue={fmtCompact(totalPlatformViews)}
              centerLabel="total views"
            />
          )}
        </ChartCard>
        )}

        {/* (14b) Videos by platform COUNT donut — BRAND variant only. The
            companion to the views donut: how many videos were posted to each
            platform (de-duped). The center reads the combined de-duped total. */}
        {showVideosDonut && (
          <ChartCard
            title="Videos by platform"
            subtitle="Posts published per platform"
            icon={Clapperboard}
            accent="var(--chart-videos)"
            height={280}
            delay={0.12}
            cardKey="videosByPlatform"
          >
            {videoSlices.length === 0 ? (
              <ChartEmpty
                icon={Clapperboard}
                message="No videos to split yet"
                hint="This counts published posts per platform. Nobody in the community has published yet."
              />
            ) : (
              <Donut
                slices={videoSlices}
                centerValue={fmtCompact(totalVideosDeduped ?? 0)}
                centerLabel="total videos"
                valueFormatter={(n) => String(Math.round(n))}
              />
            )}
          </ChartCard>
        )}

        {/* (15) View-distribution histogram. */}
        {showDist && (
        <ChartCard
          title="View distribution"
          subtitle="Posts grouped by view count"
          icon={BarChart3}
          accent="var(--chart-videos)"
          height={280}
          delay={0.15}
          cardKey="viewDistribution"
        >
          {histEmpty ? (
            <ChartEmpty
              icon={BarChart3}
              message="Nothing to group yet"
              hint="This sorts posts into view-count buckets. It needs at least one published post."
            />
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={histData}
                margin={{ top: 8, right: 12, bottom: 0, left: 0 }}
              >
                <CartesianGrid
                  stroke={GRID_STROKE}
                  strokeDasharray="3 3"
                  vertical={false}
                />
                <XAxis
                  dataKey="label"
                  tick={axisTick}
                  axisLine={false}
                  tickLine={false}
                  interval={0}
                  angle={-20}
                  textAnchor="end"
                  height={48}
                />
                <YAxis
                  tick={axisTick}
                  axisLine={false}
                  tickLine={false}
                  allowDecimals={false}
                  width={34}
                />
                <Tooltip
                  cursor={{ fill: "var(--surface-hover)", radius: 4 }}
                  contentStyle={chartTooltipStyle}
                  itemStyle={chartTooltipItemStyle}
                  labelStyle={chartTooltipLabelStyle}
                  formatter={(val) => [Number(val ?? 0), "Posts"]}
                  labelFormatter={(l) => `${l} views`}
                />
                <Bar dataKey="count" radius={[4, 4, 0, 0]} maxBarSize={48}>
                  {histData.map((b) => (
                    <Cell key={b.label} fill={seqColor(b.i)} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          )}
        </ChartCard>
        )}
      </div>
      )}
    </section>
  );
}



interface TopVideoCardProps {
  video: TopVideo;
}

function platformDot(platform: DashboardPlatform): string {
  return PLATFORM_COLORS[platform];
}


/** One vertical (9:16) thumbnail tile with a views overlay + caption. */
function TopVideoCard({ video }: TopVideoCardProps) {
  // /api/thumbnail (the self-heal route the thumbnailUrl now points at) answers
  // a terminal failure with 200 + a 1×1 GIF, so onError can't catch it — detect
  // the placeholder pixel in onLoad and flip to the icon fallback.
  const [broken, setBroken] = useState(false);
  return (
    <div className="group overflow-hidden rounded-xl surface-secondary">
      <div className="relative aspect-[9/16] w-full overflow-hidden bg-[var(--surface-secondary)]">
        {video.thumbnailUrl && !broken ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={video.thumbnailUrl}
            alt={video.caption ?? "Top video"}
            loading="lazy"
            onError={() => setBroken(true)}
            onLoad={(e) => {
              if (loadedTerminalThumbPixel(e.currentTarget)) setBroken(true);
            }}
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center">
            <ImageOff className="h-6 w-6 text-themed-dim" />
          </div>
        )}

        {/* Gradient scrim for legibility. */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-t from-black/70 to-transparent" />

        {/* Platform chip. Square, no blur, on the display fill — it sits ON
            arbitrary artwork so it keeps an opaque plate of its own rather than
            a themed surface token. */}
        <span
          className="absolute left-2 top-2 inline-flex items-center gap-1.5 bg-[var(--loud)] px-2 py-0.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--loud-text)]"
          title={PLATFORM_LABELS[video.platform]}
        >
          {/* 7px square status dot — the spec's status mark, not a bullet. */}
          <span
            aria-hidden
            className="h-[7px] w-[7px]"
            style={{ background: platformDot(video.platform) }}
          />
          {PLATFORM_LABELS[video.platform]}
        </span>

        {/* Views + engagement readout. */}
        <div className="absolute inset-x-0 bottom-0 p-2 text-white">
          <div className="flex items-center gap-2 text-xs font-semibold tabular-nums">
            <span className="inline-flex items-center gap-1">
              <Eye className="h-3 w-3" />
              {formatViewCount(video.views)}
            </span>
            <span className="inline-flex items-center gap-1 opacity-90">
              <Heart className="h-3 w-3" />
              {fmtCompact(video.likes)}
            </span>
          </div>
        </div>
      </div>

      <div className="p-2">
        <p className="truncate text-xs font-medium text-themed">
          {video.creatorName ?? "Unknown Member"}
        </p>
        <p className="truncate text-[11px] text-themed-dim">
          {video.caption?.trim() || "No caption"} · {fmtIsoDayShort(video.postedAt)}
        </p>
      </div>
    </div>
  );
}
