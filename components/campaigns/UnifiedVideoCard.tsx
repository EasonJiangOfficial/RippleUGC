"use client";

import { Instagram, Eye, Heart, MessageCircle, Link2 } from "lucide-react";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";

dayjs.extend(relativeTime);

function TikTokIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className}>
      <path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-2.88 2.5 2.89 2.89 0 0 1-2.89-2.89 2.89 2.89 0 0 1 2.89-2.89c.28 0 .54.04.79.1v-3.5a6.37 6.37 0 0 0-.79-.05A6.34 6.34 0 0 0 3.15 15a6.34 6.34 0 0 0 6.34 6.34 6.34 6.34 0 0 0 6.34-6.34V8.6a8.21 8.21 0 0 0 4.76 1.52v-3.4a4.85 4.85 0 0 1-1-.03z" />
    </svg>
  );
}

function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

interface PlatformPostInfo {
  linkId: string;
  platformPostId: string;
  platform: "INSTAGRAM" | "TIKTOK";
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
    <div className="group rounded-xl overflow-hidden bg-black/5 dark:bg-white/5 border border-themed hover:border-blue-600/30 transition-all duration-200">
      {/* Thumbnail */}
      <div className="relative aspect-[9/16] bg-black/10 dark:bg-white/5 overflow-hidden">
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
              title={`@${p.username} on ${p.platform}`}
            >
              {p.platform === "INSTAGRAM" ? (
                <Instagram className="w-3.5 h-3.5 text-blue-400" />
              ) : (
                <TikTokIcon className="w-3.5 h-3.5 text-white" />
              )}
            </div>
          ))}
        </div>

        {/* Linked badge */}
        {aggregated.postCount > 1 && (
          <div className="absolute top-2 left-2 bg-blue-600/80 backdrop-blur-sm rounded-full px-2 py-0.5 flex items-center gap-1">
            <Link2 className="w-3 h-3 text-white" />
            <span className="text-[10px] text-white font-medium">
              {aggregated.postCount} linked
            </span>
          </div>
        )}

        {/* Posted date */}
        <div className="absolute bottom-2 left-2 bg-black/60 backdrop-blur-sm rounded-full px-2 py-0.5 text-[10px] text-white">
          {dayjs(earliestPost.postedAt).fromNow()}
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
                {p.platform === "INSTAGRAM" ? (
                  <Instagram className="w-3 h-3 text-blue-400 shrink-0" />
                ) : (
                  <TikTokIcon className="w-3 h-3 shrink-0" />
                )}
                <span className="truncate">@{p.username}</span>
                <span className="ml-auto shrink-0">
                  {formatCount(p.viewCount)} views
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
