"use client";

import { useEffect, useState, useCallback } from "react";
import {
  Flame,
  Loader2,
  Eye,
  Play,
  Instagram,
  TrendingUp,
  TrendingDown,
} from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Badge } from "@/components/ui/Badge";
import { TikTokIcon } from "@/components/ui/PlatformIcon";
import { NicheFilterChips, type NicheOption } from "./NicheFilterChips";

interface TrendingItem {
  id: string;
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
  creatorHandle: string;
  caption: string | null;
  hook: string | null;
  format: string | null;
  thumbnailUrl: string | null;
  postUrl: string;
  viewCount: number;
  velocity: number;
  trendScore: number;
  direction: "rising" | "played-out" | "steady";
}

interface TrendingNowSectionProps {
  niches: NicheOption[];
}

function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

/** Velocity in views/hour, abbreviated. */
function formatVelocity(v: number): string {
  return `${formatCount(v)}/hr`;
}

/**
 * "Trending Now" — velocity-ranked feed of discovered UGC videos from the
 * continuously-ingested TrendVideo corpus. Niche-filterable.
 */
export function TrendingNowSection({ niches }: TrendingNowSectionProps) {
  const [selectedNiche, setSelectedNiche] = useState<string | null>(null);
  const [items, setItems] = useState<TrendingItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchFeed = useCallback(async (nicheId: string | null) => {
    setLoading(true);
    setError(null);
    try {
      const qs = nicheId ? `?nicheId=${encodeURIComponent(nicheId)}` : "";
      const res = await fetch(`/api/inspiration/trending${qs}`);
      if (!res.ok) throw new Error("Failed to load the trending feed");
      const data = await res.json();
      setItems(data.items ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load feed");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchFeed(selectedNiche);
  }, [fetchFeed, selectedNiche]);

  return (
    <section className="space-y-4">
      <div className="flex items-center gap-2">
        <Flame className="w-5 h-5 text-orange-400" />
        <h2 className="text-xl font-semibold text-themed">Trending Now</h2>
      </div>
      <p className="text-sm text-themed/60">
        The fastest-moving UGC videos across your niches, ranked by engagement
        velocity — views per hour, weighted for recency.
      </p>

      {niches.length > 0 && (
        <NicheFilterChips
          niches={niches}
          selectedId={selectedNiche}
          onSelect={setSelectedNiche}
        />
      )}

      {loading ? (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="w-6 h-6 animate-spin text-themed/40" />
        </div>
      ) : error ? (
        <p className="text-sm text-red-400 py-6">{error}</p>
      ) : items.length === 0 ? (
        <div className="text-center py-12 text-themed/40 text-sm">
          <Flame className="w-8 h-8 mx-auto mb-2 opacity-30" />
          <p>
            No trending videos yet — the trend index fills in as the ingestion
            pipeline runs. Check back soon.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
          {items.map((item, i) => (
            <TrendingVideoCard key={item.id} item={item} rank={i + 1} />
          ))}
        </div>
      )}
    </section>
  );
}

/** A single video tile in the Trending Now grid. */
function TrendingVideoCard({
  item,
  rank,
}: {
  item: TrendingItem;
  rank: number;
}) {
  return (
    <GlassCard className="!p-0 overflow-hidden flex flex-col">
      <a
        href={item.postUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="relative aspect-[9/16] block surface-secondary group"
      >
        {item.thumbnailUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={item.thumbnailUrl}
            alt={item.hook ?? item.caption ?? "Trending video"}
            className="w-full h-full object-cover transition-transform group-hover:scale-105"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-themed/20">
            <Play className="w-6 h-6" />
          </div>
        )}

        {/* Rank badge */}
        <div className="absolute top-1.5 left-1.5 w-6 h-6 rounded-full bg-black/70 text-white text-xs font-bold flex items-center justify-center">
          {rank}
        </div>
        {/* Platform icon */}
        <div className="absolute top-1.5 right-1.5">
          {item.platform === "TIKTOK" ? (
            <TikTokIcon className="w-4 h-4 text-white drop-shadow" />
          ) : (
            <Instagram className="w-4 h-4 text-white drop-shadow" />
          )}
        </div>
        {/* Velocity overlay */}
        <div className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/80 to-transparent px-1.5 py-1.5 flex items-center justify-between">
          <span className="flex items-center gap-0.5 text-[10px] text-white font-medium">
            <Eye className="w-3 h-3" />
            {formatCount(item.viewCount)}
          </span>
          <span className="flex items-center gap-0.5 text-[10px] text-orange-300 font-semibold">
            <Flame className="w-3 h-3" />
            {formatVelocity(item.velocity)}
          </span>
        </div>
      </a>

      <div className="p-2.5 flex flex-col gap-1.5">
        <p className="text-xs text-themed/70 truncate">@{item.creatorHandle}</p>
        {item.hook && (
          <p className="text-[11px] text-themed/50 line-clamp-2">{item.hook}</p>
        )}
        <div className="flex items-center gap-1.5 flex-wrap">
          {item.format && (
            <Badge variant="glass" className="!text-[10px] !px-2 !py-0">
              {item.format}
            </Badge>
          )}
          {item.direction === "rising" && (
            <Badge variant="success" className="!text-[10px] !px-2 !py-0">
              <TrendingUp className="w-3 h-3 mr-0.5" />
              Rising
            </Badge>
          )}
          {item.direction === "played-out" && (
            <Badge variant="warning" className="!text-[10px] !px-2 !py-0">
              <TrendingDown className="w-3 h-3 mr-0.5" />
              Cooling
            </Badge>
          )}
        </div>
      </div>
    </GlassCard>
  );
}
