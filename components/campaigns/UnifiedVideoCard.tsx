"use client";

import { Instagram, Eye, Heart, MessageCircle, Link2 } from "lucide-react";
import {
  FacebookIcon,
  TikTokIcon,
  YouTubeIcon,
} from "@/components/ui/PlatformIcon";
import { timeAgo } from "@/lib/relative-time";
import { formatHandle } from "@/lib/platform-display";
import { formatViewCount } from "@/lib/format-views";

function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

/** A unified video can span Instagram, TikTok, YouTube and Facebook — all 4. */
type MatchPlatform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK";

/**
 * Platform icon for a unified-video post. Handles all 4 platforms — a
 * YouTube or Facebook post must NOT fall through to the TikTok icon.
 */
function PlatformBadgeIcon({
  platform,
  className,
}: {
  platform: MatchPlatform;
  className: string;
}) {
  if (platform === "INSTAGRAM")
    return <Instagram className={`${className} text-[var(--color-instagram)]`} />;
  if (platform === "YOUTUBE")
    return <YouTubeIcon className={`${className} text-[var(--chart-youtube)]`} />;
  if (platform === "FACEBOOK")
    return <FacebookIcon className={`${className} text-[var(--chart-facebook)]`} />;
  return <TikTokIcon className={className} />;
}

interface PlatformPostInfo {
  linkId: string;
  platformPostId: string;
  platform: MatchPlatform;
  username: string;
  caption: string | null;
  mediaUrl: string | null;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: string;
}

interface UnifiedVideoCardProps {
  id: string;
  label: string | null;
  platformPosts: PlatformPostInfo[];
  aggregated: {
    totalViews: number;
    totalLikes: number;
    totalComments: number;
    platformCount: number;
    postCount: number;
  };
}

export function UnifiedVideoCard({
  label,
  platformPosts,
  aggregated,
}: UnifiedVideoCardProps) {
  // Use the first available thumbnail
  const thumbnail = platformPosts.find((p) => p.mediaUrl)?.mediaUrl ?? null;
  const caption = platformPosts.find((p) => p.caption)?.caption ?? null;
  const earliestPost = platformPosts.reduce(
    (earliest, p) =>
      new Date(p.postedAt) < new Date(earliest.postedAt) ? p : earliest,
    platformPosts[0]
  );

  return (
    <div className="group rounded-xl overflow-hidden surface-secondary border border-themed hover:border-[color-mix(in_srgb,var(--color-primary)_52%,transparent)] transition-all duration-200">
      {/* Thumbnail */}
      <div className="relative aspect-[9/16] bg-[var(--surface-hover)] overflow-hidden">
        {thumbnail ? (
          <img
            src={thumbnail}
            alt={label ?? caption ?? "Video thumbnail"}
            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-themed/30">
            <Eye className="w-8 h-8" />
          </div>
        )}

        {/* Platform badges — show all platforms this video is on */}
        <div className="absolute top-2 right-2 flex gap-1">
          {platformPosts.map((p) => (
            <div
              key={p.linkId}
              className="bg-black/60 backdrop-blur-sm rounded-full p-1.5"
              title={`${formatHandle(p.username)} on ${p.platform}`}
            >
              <PlatformBadgeIcon platform={p.platform} className="w-3.5 h-3.5" />
            </div>
          ))}
        </div>

        {/* Linked badge */}
        {aggregated.postCount > 1 && (
          <div className="absolute top-2 left-2 bg-[color-mix(in_srgb,var(--color-primary)_14%,transparent)] backdrop-blur-sm rounded-full px-2 py-0.5 flex items-center gap-1">
            <Link2 className="w-3 h-3 text-white" />
            <span className="text-[10px] text-white font-medium">
              {aggregated.postCount} linked
            </span>
          </div>
        )}

        {/* Posted date */}
        <div className="absolute bottom-2 left-2 bg-black/60 backdrop-blur-sm rounded-full px-2 py-0.5 text-[10px] text-white">
          {timeAgo(earliestPost.postedAt)}
        </div>
      </div>

      {/* Aggregated metrics */}
      <div className="p-3 space-y-2">
        {/* Total stats row */}
        <div className="flex items-center gap-3 text-xs text-themed/60">
          {aggregated.totalViews > 0 && (
            <span className="flex items-center gap-1">
              <Eye className="w-3 h-3" />
              {formatCount(aggregated.totalViews)}
            </span>
          )}
          <span className="flex items-center gap-1">
            <Heart className="w-3 h-3" />
            {formatCount(aggregated.totalLikes)}
          </span>
          <span className="flex items-center gap-1">
            <MessageCircle className="w-3 h-3" />
            {formatCount(aggregated.totalComments)}
          </span>
        </div>

        {/* Per-platform breakdown */}
        {aggregated.postCount > 1 && (
          <div className="space-y-1">
            {platformPosts.map((p) => (
              <div
                key={p.linkId}
                className="flex items-center gap-2 text-[11px] text-themed/50"
              >
                <PlatformBadgeIcon platform={p.platform} className="w-3 h-3 shrink-0" />
                <span className="truncate">{formatHandle(p.username)}</span>
                <span className="ml-auto shrink-0">
                  {formatViewCount(p.viewCount)} views
                </span>
              </div>
            ))}
          </div>
        )}

        {/* Caption */}
        {(label ?? caption) && (
          <p className="text-xs text-themed/70 line-clamp-2 leading-relaxed">
            {label ?? caption}
          </p>
        )}
      </div>
    </div>
  );
}
