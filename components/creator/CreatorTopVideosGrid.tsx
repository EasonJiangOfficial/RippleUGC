"use client";

import { Eye, Video, Instagram } from "lucide-react";
import { PostThumbnail } from "@/components/posts/PostThumbnail";
import {
  TikTokIcon,
  YouTubeIcon,
  FacebookIcon,
} from "@/components/ui/PlatformIcon";
import { getPlatformVideoUrl } from "@/lib/platform-display";
import { formatCompactCount } from "@/lib/format-views";

/** Top-video row on brand/community creator-detail pages. */
export interface CreatorDetailTopVideo {
  postId: string;
  platformPostId: string;
  platform: string;
  thumbnail: string | null;
  views: number;
  publishedAt: string;
  permalinkUrl: string | null;
  username: string | null;
}

function formatNumber(n: number): string {
  // Unit ladder, carry rule and B tier live in formatCompactCount
  // (lib/format-views.ts). A private ladder here printed "1000.0K" for 999,950.
  return formatCompactCount(n);
}

function platformLabel(platform: string): string {
  switch (platform) {
    case "INSTAGRAM":
      return "Instagram";
    case "TIKTOK":
      return "TikTok";
    case "YOUTUBE":
      return "YouTube";
    case "FACEBOOK":
      return "Facebook";
    default:
      return platform;
  }
}

function PlatformGlyph({
  platform,
  className = "h-4 w-4",
}: {
  platform: string;
  className?: string;
}) {
  if (platform === "INSTAGRAM") {
    return (
      <span role="img" aria-label="Instagram" className="inline-flex">
        <Instagram className={`${className} text-[var(--color-instagram)]`} />
      </span>
    );
  }
  if (platform === "TIKTOK") {
    return (
      <span role="img" aria-label="TikTok" className="inline-flex">
        <TikTokIcon className={`${className} text-themed`} />
      </span>
    );
  }
  if (platform === "YOUTUBE") {
    return (
      <span role="img" aria-label="YouTube" className="inline-flex">
        <YouTubeIcon className={className} />
      </span>
    );
  }
  if (platform === "FACEBOOK") {
    return (
      <span role="img" aria-label="Facebook" className="inline-flex">
        <FacebookIcon className={`${className} text-[#1877F2]`} />
      </span>
    );
  }
  return null;
}

function CreatorTopVideoTile({
  video,
  healUrl,
}: {
  video: CreatorDetailTopVideo;
  /** See {@link CreatorTopVideosGridProps.thumbnailHealUrl}. */
  healUrl?: string | null;
}) {
  const postUrl = getPlatformVideoUrl(
    video.platform,
    video.platformPostId,
    video.username ?? "",
    video.permalinkUrl,
  );
  const label = postUrl
    ? `Open this ${platformLabel(video.platform)} post (${formatNumber(video.views)} views)`
    : undefined;

  const tile = (
    <div className="group relative overflow-hidden rounded-lg surface-secondary border border-themed">
      <div className="relative aspect-[9/16] w-full bg-[var(--surface)]">
        <PostThumbnail
          src={video.thumbnail}
          healUrl={healUrl}
          alt=""
          imgClassName="h-full w-full object-cover transition-opacity group-hover:opacity-90"
          fallback={
            <div className="flex h-full w-full items-center justify-center">
              <Video className="h-6 w-6 text-themed-dim" />
            </div>
          }
        />
        <span className="absolute left-1.5 top-1.5">
          <PlatformGlyph platform={video.platform} className="h-4 w-4" />
        </span>
      </div>
      <div className="flex items-center gap-1.5 px-2 py-1.5">
        <Eye className="h-3 w-3 shrink-0 text-[var(--color-primary)]" />
        <span className="text-xs font-medium text-themed tabular-nums">
          {formatNumber(video.views)}
        </span>
      </div>
    </div>
  );

  if (!postUrl) return tile;

  return (
    <a
      href={postUrl}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={label}
      className="block rounded-lg transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
    >
      {tile}
    </a>
  );
}

interface CreatorTopVideosGridProps {
  videos: CreatorDetailTopVideo[];
  /**
   * Self-heal endpoint builder for a tile's thumbnail, keyed by the
   * PlatformPost ROW id (B4 second rung — mirrors `thumbnailHealUrl` on
   * `BrandTopVideos`/`LatestPostsSection`). `video.thumbnail` already points
   * at the self-healing `/api/thumbnail` route (see the callers), so this is
   * a belt-and-braces retry through the LENS-scoped heal route when that
   * itself errors; omit to skip the second rung (falls straight to the
   * placeholder, like before this prop existed).
   */
  thumbnailHealUrl?: (postId: string) => string;
}

/** Grid of a creator's top-performing videos — each tile opens the live post. */
export function CreatorTopVideosGrid({
  videos,
  thumbnailHealUrl,
}: CreatorTopVideosGridProps) {
  if (videos.length === 0) {
    return <p className="text-sm text-themed-dim">No videos synced yet.</p>;
  }

  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {videos.map((video) => (
        <CreatorTopVideoTile
          key={video.postId}
          video={video}
          healUrl={thumbnailHealUrl ? thumbnailHealUrl(video.postId) : null}
        />
      ))}
    </div>
  );
}
