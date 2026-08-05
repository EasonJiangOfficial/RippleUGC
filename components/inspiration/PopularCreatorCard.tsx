"use client";

import { useState } from "react";
import { Instagram, Users, Eye, Play, ArrowUpRight } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { TikTokIcon } from "@/components/ui/PlatformIcon";
import {
  proxiedThumbUrl,
  selfHealingThumbUrl,
} from "@/lib/inspiration/thumbnail-proxy";
import { CopyLinkButton } from "./CopyLinkButton";
import { InspirationThumb } from "./InspirationThumb";
import { formatCompact } from "./format";
import { canPlayInline } from "./InlineVideoPlayer";
import type { VideoPreviewItem } from "./VideoPreviewSlideout";
import { getPlatformProfileUrl } from "@/lib/platform-display";
import { isPlaceholderHandle } from "@/lib/inspiration/placeholder-handle";

export interface PopularCreatorCardData {
  id: string;
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
  username: string;
  displayName: string | null;
  profilePicUrl: string | null;
  followerCount: number | null;
  videoCount: number;
  /** See `PopularCreator.recencyFallback` in lib/inspiration/popular-creators.ts. */
  recencyFallback: boolean;
  topVideos: Array<{
    id: string;
    thumbnailUrl: string | null;
    postUrl: string;
    viewCount: number;
    likeCount: number;
  }>;
}

/** Card for one admin-curated popular creator on the Inspiration page. */
export function PopularCreatorCard({
  creator,
  onOpenVideo,
}: {
  creator: PopularCreatorCardData;
  /**
   * INSTAGRAM/TIKTOK tile click → open the on-RippleUGC video preview
   * slide-out (owner: videos must play on RippleUGC, never link out for a
   * platform that can play here — see `canPlayInline`). YOUTUBE tiles link
   * out instead — see VideoThumb's doc comment below for why. Optional so
   * this component still renders standalone in tests/callers that don't
   * need the interaction wired up.
   */
  onOpenVideo?: (item: VideoPreviewItem) => void;
}) {
  const [profileBroken, setProfileBroken] = useState(false);
  // Profile pics stay on the byte-forwarding proxy: /api/thumbnail self-heals
  // VIDEO rows only (no PublicCreator source type), and the platform-glyph
  // fallback below is an acceptable render when a pic eventually expires.
  const proxiedProfilePic = proxiedThumbUrl(creator.profilePicUrl);
  // An unresolved `ref:<platform>:<id>` synthetic placeholder (see
  // lib/inspiration/placeholder-handle.ts) has no real account behind it —
  // getPlatformProfileUrl returns null for one on every platform, and this
  // card must never link out to a constructed instagram.com/tiktok.com URL
  // built from the raw placeholder key, nor print that key as text.
  const isPlaceholder = isPlaceholderHandle(creator.username);
  const profileHref = getPlatformProfileUrl(creator.platform, creator.username);
  const nameLabel =
    creator.displayName || (isPlaceholder ? "Unknown creator" : `@${creator.username}`);
  return (
    <GlassCard className="flex flex-col gap-3.5 !p-4 transition-colors hover:bg-themed-hover">
      {/* Header */}
      <div className="flex items-center gap-3">
        <div className="h-11 w-11 shrink-0 overflow-hidden rounded-full surface-secondary ring-1 ring-[var(--glass-border)]">
          {proxiedProfilePic && !profileBroken ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={proxiedProfilePic}
              alt={`${creator.displayName || (isPlaceholder ? "Unknown creator" : creator.username)} profile photo`}
              loading="lazy"
              decoding="async"
              onError={() => setProfileBroken(true)}
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-themed-dim">
              {creator.platform === "TIKTOK" ? (
                <TikTokIcon className="h-5 w-5" />
              ) : (
                <Instagram className="h-5 w-5" />
              )}
            </div>
          )}
        </div>
        <div className="min-w-0 flex-1">
          {profileHref ? (
            <a
              href={profileHref}
              target="_blank"
              rel="noopener noreferrer"
              className="group inline-flex max-w-full items-center gap-1 truncate rounded text-sm font-semibold text-themed transition-colors hover:text-[var(--color-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)]"
            >
              <span className="truncate">{nameLabel}</span>
              <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-themed-dim opacity-0 transition-opacity group-hover:opacity-100" />
            </a>
          ) : (
            <span className="inline-flex max-w-full items-center gap-1 truncate rounded text-sm font-semibold text-themed">
              <span className="truncate">{nameLabel}</span>
            </span>
          )}
          {!isPlaceholder && (
            <p className="truncate text-xs text-themed-dim">
              @{creator.username}
            </p>
          )}
        </div>
        {creator.platform === "TIKTOK" ? (
          <TikTokIcon className="h-4 w-4 shrink-0 text-themed-muted" />
        ) : (
          <Instagram className="h-4 w-4 shrink-0 text-instagram" />
        )}
      </div>

      {/* Stats */}
      <div className="flex items-center gap-4 text-xs text-themed-muted">
        {creator.followerCount !== null && (
          <span className="flex items-center gap-1.5">
            <Users className="h-3.5 w-3.5 text-themed-dim" />
            <span className="tabular-nums">
              {formatCompact(creator.followerCount)}
            </span>{" "}
            followers
          </span>
        )}
        {/* Recency is irrelevant on this card (owner ruling 2026-07-24) — a
            creator with nothing posted in the last 30 days still shows their
            all-time top videos above with no visual difference from any
            other card. `recencyFallback` stays wired through as neutral,
            hover-only metadata (not a visible warning) rather than being
            dropped outright, so it's still there if a future surface wants
            it. */}
        <span
          className="flex items-center gap-1.5"
          title={
            creator.recencyFallback
              ? "Showing this creator's all-time top videos"
              : undefined
          }
        >
          <Play className="h-3.5 w-3.5 text-themed-dim" />
          <span>
            <span className="tabular-nums">{creator.videoCount}</span> videos
          </span>
        </span>
      </div>

      {/* Top videos */}
      {creator.topVideos.length > 0 && (
        <div className="grid grid-cols-3 gap-1.5">
          {creator.topVideos.map((v) => (
            <VideoThumb
              key={v.id}
              video={v}
              creator={creator}
              onOpenVideo={onOpenVideo}
            />
          ))}
        </div>
      )}
    </GlassCard>
  );
}

/**
 * One 9:16 video thumbnail tile. Routes through the SELF-HEALING
 * `/api/thumbnail` route (these are PublicCreatorVideo rows): an expired
 * Instagram/TikTok signed URL is recovered via free IG oEmbed and mirrored to
 * durable storage instead of 410ing. Swaps to a generic icon on hard failure.
 *
 * Clicking an INSTAGRAM or TIKTOK tile opens the on-RippleUGC video preview
 * slide-out — never a link out (owner: videos must play on RippleUGC, no
 * button to leave the app; "why isn't this available for trending posts, I
 * don't care what the source is you just need to download it and display it
 * on Ripple"). TikTok inspiration videos are now downloaded on first play and
 * mirrored to our own storage (`lib/inspiration/video-mirror.ts`) rather than
 * linked out — `InlineVideoPlayer` resolves them via a probe/poll state
 * machine, see its module doc. YOUTUBE tiles still fall back to the ORIGINAL
 * external-link behavior: there is no YouTube scraper anywhere in this
 * codebase that ever captures playable media
 * (lib/scrape/refresh-public-creator.ts skips YOUTUBE gracefully), and the
 * single-post recovery fallback (lib/inspiration/transcript-recovery.ts) only
 * supports INSTAGRAM. Routing a YOUTUBE tile into the slide-out would open a
 * panel that can never play anything — a dead end where a working external
 * link used to be. `canPlayInline` (imported from InlineVideoPlayer.tsx, the
 * single source of truth for which platforms play inline) treats an
 * absent/unknown platform value as NOT-playable (fails toward the working
 * link, never toward a dead panel).
 */
function VideoThumb({
  video,
  creator,
  onOpenVideo,
}: {
  video: PopularCreatorCardData["topVideos"][number];
  creator: PopularCreatorCardData;
  onOpenVideo?: (item: VideoPreviewItem) => void;
}) {
  const proxied = selfHealingThumbUrl(
    video.id,
    "PUBLIC_CREATOR_VIDEO",
    video.thumbnailUrl,
  );
  const playsInline = canPlayInline(creator.platform);
  const thumbBody = (
    <>
      <InspirationThumb
        src={proxied}
        alt=""
        imgClassName="group-hover:scale-[1.05]"
      />
      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent px-1.5 py-1">
        <span className="flex items-center gap-0.5 text-[10px] font-medium text-white">
          <Eye className="h-3 w-3" />
          {formatCompact(video.viewCount)}
        </span>
      </div>
    </>
  );
  // The copy-link button lives OUTSIDE the tile trigger (a <button> can't
  // nest inside another <button>, and a <button> can't nest inside an <a>
  // either — both are interactive content), so wrap the tile in a relative
  // container and overlay the button regardless of which trigger renders
  // below.
  return (
    <div className="group relative aspect-[9/16]">
      <div className="absolute right-1 top-1 z-10">
        <CopyLinkButton
          postUrl={video.postUrl}
          platform={creator.platform}
          className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-black/60 text-white opacity-0 pointer-events-none backdrop-blur-sm transition-opacity hover:bg-black/80 focus-visible:opacity-100 focus-visible:pointer-events-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)] group-hover:opacity-100 group-hover:pointer-events-auto"
        />
      </div>
      {playsInline ? (
        <button
          type="button"
          onClick={() =>
            onOpenVideo?.({
              id: video.id,
              platform: creator.platform,
              source: "PUBLIC_CREATOR_VIDEO",
              thumbnailUrl: video.thumbnailUrl,
              title: null,
              // An unresolved `ref:` placeholder creator has no real handle
              // to show in the preview slide-out's subtitle — suppress it
              // rather than surfacing the raw placeholder key.
              subtitle: isPlaceholderHandle(creator.username)
                ? null
                : `@${creator.username}`,
              postUrl: video.postUrl,
            })
          }
          className="block h-full w-full overflow-hidden rounded-lg surface-secondary text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)]"
          aria-label={`Play video with ${formatCompact(video.viewCount)} views`}
        >
          {thumbBody}
        </button>
      ) : (
        <a
          href={video.postUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="block h-full w-full overflow-hidden rounded-lg surface-secondary text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)]"
          aria-label={`Open video with ${formatCompact(video.viewCount)} views`}
        >
          {thumbBody}
        </a>
      )}
    </div>
  );
}
