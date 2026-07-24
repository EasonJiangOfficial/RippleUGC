"use client";

import { useState } from "react";
import {
  TrendingUp,
  TrendingDown,
  FlaskConical,
  Eye,
  Play,
  Instagram,
  Flame,
} from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Badge } from "@/components/ui/Badge";
import { TikTokIcon } from "@/components/ui/PlatformIcon";
import {
  loadedTerminalThumbPixel,
  selfHealingThumbUrl,
} from "@/lib/inspiration/thumbnail-proxy";
import { formatCompact } from "./format";
import type { VideoPreviewItem } from "./VideoPreviewSlideout";

export interface TrendingFormatCardData {
  id: string;
  name: string;
  description: string;
  currentNicheIds: string[];
  experimentalNicheIds: string[];
  exampleVideos: Array<{
    id: string;
    platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
    postUrl: string;
    caption: string | null;
    thumbnailUrl: string | null;
    viewCount: number;
    /** ISO post date of the example video, or null if unknown. Used by the
     *  section's Week/Month recency filter. */
    postedAt?: string | null;
  }>;
}

/** Live trend signal for a format, computed from the ingested TrendVideo corpus. */
export interface FormatTrendSignal {
  /** Mean trendScore across the format's recent videos. */
  trendScore: number;
  videoCount: number;
  direction: "rising" | "played-out" | "steady";
}

interface TrendingFormatCardProps {
  format: TrendingFormatCardData;
  /** id → name lookup so the card can label its niche tags. */
  nicheNames: Record<string, string>;
  /** Live trend signal from the ingested corpus — shown as a badge if present. */
  trendSignal?: FormatTrendSignal;
  /**
   * INSTAGRAM example-video tile click → open the on-RippleUGC video preview
   * slide-out (owner: videos must play on RippleUGC, never link out for a
   * platform that can play here). TIKTOK/YOUTUBE tiles link out instead —
   * see ExampleVideoThumb's doc comment below for why. Optional so this
   * component still renders standalone in tests/callers that don't need the
   * interaction wired up.
   */
  onOpenVideo?: (item: VideoPreviewItem) => void;
}

/** Card for one admin-authored trending format on the Inspiration page. */
export function TrendingFormatCard({
  format,
  nicheNames,
  trendSignal,
  onOpenVideo,
}: TrendingFormatCardProps) {
  const currentNiches = format.currentNicheIds
    .map((id) => nicheNames[id])
    .filter(Boolean);
  const experimentalNiches = format.experimentalNicheIds
    .map((id) => nicheNames[id])
    .filter(Boolean);

  return (
    <GlassCard className="flex flex-col gap-4 !p-5">
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-semibold text-themed">{format.name}</h3>
          <p className="mt-1 whitespace-pre-line text-sm leading-relaxed text-themed-muted">
            {format.description}
          </p>
        </div>
        {trendSignal && (
          <div className="flex shrink-0 flex-col items-end gap-1.5">
            <Badge variant="glass" className="!px-2 !py-0.5 !text-[10px]">
              <Flame className="mr-0.5 h-3 w-3 text-blue-500" />
              {formatCompact(trendSignal.trendScore)}
            </Badge>
            {trendSignal.direction === "rising" && (
              <Badge variant="success" className="!px-2 !py-0.5 !text-[10px]">
                <TrendingUp className="mr-0.5 h-3 w-3" />
                Rising
              </Badge>
            )}
            {trendSignal.direction === "played-out" && (
              <Badge variant="warning" className="!px-2 !py-0.5 !text-[10px]">
                <TrendingDown className="mr-0.5 h-3 w-3" />
                Played out
              </Badge>
            )}
          </div>
        )}
      </div>

      {/* Niche tags */}
      {(currentNiches.length > 0 || experimentalNiches.length > 0) && (
        <div className="flex flex-col gap-2 border-t border-themed pt-3">
          {currentNiches.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-themed-dim">
                Working now
              </span>
              {currentNiches.map((name) => (
                <Badge key={name} variant="success">
                  {name}
                </Badge>
              ))}
            </div>
          )}
          {experimentalNiches.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-themed-dim">
                <FlaskConical className="h-3 w-3" />
                Experimental
              </span>
              {experimentalNiches.map((name) => (
                <Badge key={name} variant="warning">
                  {name}
                </Badge>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Example videos */}
      {format.exampleVideos.length > 0 && (
        <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
          {format.exampleVideos.map((v) => (
            <ExampleVideoThumb
              key={v.id}
              video={v}
              formatName={format.name}
              onOpenVideo={onOpenVideo}
            />
          ))}
        </div>
      )}
    </GlassCard>
  );
}

/**
 * Per-tile state container so each thumbnail can independently error-swap.
 * Clicking an INSTAGRAM tile opens the on-RippleUGC video preview slide-out —
 * never a link to Instagram (owner: videos must play on RippleUGC, no button
 * to leave the app). TIKTOK and YOUTUBE tiles fall back to the ORIGINAL
 * external-link behavior instead: no scraper in this codebase ever populates
 * a playable media URL for either platform (TikTok's `mediaUrl` field is
 * declared but never assigned in lib/scrape/tiktok-inspiration.ts; there is
 * no YouTube scraper in lib/scrape/ at all), and the single-post recovery
 * fallback (lib/inspiration/transcript-recovery.ts) only supports INSTAGRAM.
 * Routing these platforms into the slide-out would open a panel that can
 * never play anything — a dead end where a working external link used to be.
 * A platform value that's absent/unknown at runtime is treated as
 * NOT-Instagram (fails toward the working link, never toward a dead panel).
 */
function ExampleVideoThumb({
  video,
  formatName,
  onOpenVideo,
}: {
  video: TrendingFormatCardData["exampleVideos"][number];
  formatName: string;
  onOpenVideo?: (item: VideoPreviewItem) => void;
}) {
  const [broken, setBroken] = useState(false);
  // Self-healing /api/thumbnail (NOT the byte-forwarding proxy): the stored
  // IG/TikTok signed CDN URL expires within hours, and the proxy just 410s on
  // an expired URL. The self-healing route re-fetches a fresh URL via free
  // IG oEmbed and mirrors the bytes durably, so the tile recovers instead of
  // rotting.
  const proxied = selfHealingThumbUrl(
    video.id,
    "TRENDING_FORMAT_EXAMPLE",
    video.thumbnailUrl,
  );
  const isInstagram = video.platform === "INSTAGRAM";
  const thumbBody = (
    <>
      {proxied && !broken ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={proxied}
          alt={video.caption ?? ""}
          loading="lazy"
          decoding="async"
          onError={() => setBroken(true)}
          // /api/thumbnail answers terminal failure with 200 + a 1×1 GIF
          // (never a broken-image glyph), so onError can't catch it — detect
          // the placeholder pixel and flip to the icon fallback.
          onLoad={(e) => {
            if (loadedTerminalThumbPixel(e.currentTarget)) setBroken(true);
          }}
          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.05]"
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center text-themed-dim">
          <Play className="h-5 w-5" />
        </div>
      )}
      <div className="absolute right-1 top-1">
        {video.platform === "TIKTOK" ? (
          <TikTokIcon className="h-3.5 w-3.5 text-white drop-shadow" />
        ) : (
          <Instagram className="h-3.5 w-3.5 text-white drop-shadow" />
        )}
      </div>
      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent px-1.5 py-1">
        <span className="flex items-center gap-0.5 text-[10px] font-medium text-white">
          <Eye className="h-3 w-3" />
          {formatCompact(video.viewCount)}
        </span>
      </div>
    </>
  );
  return isInstagram ? (
    <button
      type="button"
      onClick={() =>
        onOpenVideo?.({
          id: video.id,
          platform: video.platform,
          source: "TRENDING_FORMAT_EXAMPLE",
          thumbnailUrl: video.thumbnailUrl,
          title: video.caption,
          subtitle: `Example — ${formatName}`,
          postUrl: video.postUrl,
        })
      }
      className="group relative block aspect-[9/16] w-full overflow-hidden rounded-lg surface-secondary text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60"
      aria-label={`Play example video with ${formatCompact(video.viewCount)} views`}
    >
      {thumbBody}
    </button>
  ) : (
    <a
      href={video.postUrl}
      target="_blank"
      rel="noopener noreferrer"
      className="group relative block aspect-[9/16] w-full overflow-hidden rounded-lg surface-secondary text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60"
      aria-label={`Open example video with ${formatCompact(video.viewCount)} views`}
    >
      {thumbBody}
    </a>
  );
}
