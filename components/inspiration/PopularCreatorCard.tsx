"use client";

import { Instagram, Users, Eye, Play } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { TikTokIcon } from "@/components/ui/PlatformIcon";

export interface PopularCreatorCardData {
  id: string;
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
  username: string;
  displayName: string | null;
  profilePicUrl: string | null;
  followerCount: number | null;
  videoCount: number;
  topVideos: Array<{
    id: string;
    thumbnailUrl: string | null;
    postUrl: string;
    viewCount: number;
    likeCount: number;
  }>;
}

function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function profileUrl(
  platform: PopularCreatorCardData["platform"],
  username: string,
): string {
  if (platform === "TIKTOK") return `https://www.tiktok.com/@${username}`;
  if (platform === "YOUTUBE") return `https://www.youtube.com/@${username}`;
  return `https://www.instagram.com/${username}`;
}

/** Card for one admin-curated popular creator on the Inspiration page. */
export function PopularCreatorCard({
  creator,
}: {
  creator: PopularCreatorCardData;
}) {
  return (
    <GlassCard className="!p-4 flex flex-col gap-3">
      {/* Header */}
      <div className="flex items-center gap-3">
        <div className="w-11 h-11 rounded-full overflow-hidden surface-secondary flex-shrink-0">
          {creator.profilePicUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={creator.profilePicUrl}
              alt={creator.username}
              className="w-full h-full object-cover"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center text-themed/30">
              {creator.platform === "TIKTOK" ? (
                <TikTokIcon className="w-5 h-5" />
              ) : (
                <Instagram className="w-5 h-5" />
              )}
            </div>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <a
            href={profileUrl(creator.platform, creator.username)}
            target="_blank"
            rel="noopener noreferrer"
            className="block text-sm font-semibold text-themed truncate hover:text-blue-400 transition-colors"
          >
            {creator.displayName || `@${creator.username}`}
          </a>
          <p className="text-xs text-themed/50 truncate">@{creator.username}</p>
        </div>
        {creator.platform === "TIKTOK" ? (
          <TikTokIcon className="w-4 h-4 text-themed/60 flex-shrink-0" />
        ) : (
          <Instagram className="w-4 h-4 text-blue-400 flex-shrink-0" />
        )}
      </div>

      {/* Stats */}
      <div className="flex items-center gap-4 text-xs text-themed/60">
        {creator.followerCount !== null && (
          <span className="flex items-center gap-1">
            <Users className="w-3.5 h-3.5" />
            {formatCount(creator.followerCount)}
          </span>
        )}
        <span className="flex items-center gap-1">
          <Play className="w-3.5 h-3.5" />
          {creator.videoCount} videos
        </span>
      </div>

      {/* Top videos */}
      {creator.topVideos.length > 0 && (
        <div className="grid grid-cols-3 gap-1.5">
          {creator.topVideos.map((v) => (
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
                  alt=""
                  className="w-full h-full object-cover transition-transform group-hover:scale-105"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-themed/20">
                  <Play className="w-5 h-5" />
                </div>
              )}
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
