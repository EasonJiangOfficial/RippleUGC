"use client";

import { TrendingUp, FlaskConical, Eye, Play, Instagram } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Badge } from "@/components/ui/Badge";
import { TikTokIcon } from "@/components/ui/PlatformIcon";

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
  }>;
}

function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

interface TrendingFormatCardProps {
  format: TrendingFormatCardData;
  /** id → name lookup so the card can label its niche tags. */
  nicheNames: Record<string, string>;
}

/** Card for one admin-authored trending format on the Inspiration page. */
export function TrendingFormatCard({
  format,
  nicheNames,
}: TrendingFormatCardProps) {
  const currentNiches = format.currentNicheIds
    .map((id) => nicheNames[id])
    .filter(Boolean);
  const experimentalNiches = format.experimentalNicheIds
    .map((id) => nicheNames[id])
    .filter(Boolean);

  return (
    <GlassCard className="!p-5 flex flex-col gap-4">
      {/* Header */}
      <div className="flex items-start gap-2">
        <TrendingUp className="w-5 h-5 text-amber-400 flex-shrink-0 mt-0.5" />
        <div className="min-w-0">
          <h3 className="text-base font-semibold text-themed">{format.name}</h3>
          <p className="text-sm text-themed/60 mt-1 whitespace-pre-line">
            {format.description}
          </p>
        </div>
      </div>

      {/* Niche tags */}
      {(currentNiches.length > 0 || experimentalNiches.length > 0) && (
        <div className="flex flex-col gap-2">
          {currentNiches.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[10px] uppercase tracking-wider text-themed/40 font-medium">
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
              <span className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-themed/40 font-medium">
                <FlaskConical className="w-3 h-3" />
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
        <div className="grid grid-cols-3 sm:grid-cols-4 gap-1.5">
          {format.exampleVideos.map((v) => (
            <a
              key={v.id}
              href={v.postUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="relative aspect-[9/16] rounded-lg overflow-hidden surface-secondary group block"
            >
              {v.thumbnailUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={v.thumbnailUrl}
                  alt={v.caption ?? "Example video"}
                  className="w-full h-full object-cover transition-transform group-hover:scale-105"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-themed/20">
                  <Play className="w-5 h-5" />
                </div>
              )}
              <div className="absolute top-1 right-1">
                {v.platform === "TIKTOK" ? (
                  <TikTokIcon className="w-3.5 h-3.5 text-white drop-shadow" />
                ) : (
                  <Instagram className="w-3.5 h-3.5 text-white drop-shadow" />
                )}
              </div>
              <div className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/70 to-transparent px-1.5 py-1">
                <span className="flex items-center gap-0.5 text-[10px] text-white font-medium">
                  <Eye className="w-3 h-3" />
                  {formatCount(v.viewCount)}
                </span>
              </div>
            </a>
          ))}
        </div>
      )}
    </GlassCard>
  );
}
