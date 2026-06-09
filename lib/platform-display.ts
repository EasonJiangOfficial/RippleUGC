/**
 * Platform display helpers — public post URLs and per-platform styling.
 *
 * Generic across all 4 supported platforms (Instagram / TikTok / YouTube /
 * Facebook). A YouTube/Facebook post must NOT fall through to TikTok
 * styling or a null URL — that was the "video cards don't show YouTube"
 * bug class.
 */

export type SupportedPlatform =
  | "INSTAGRAM"
  | "TIKTOK"
  | "YOUTUBE"
  | "FACEBOOK";

/**
 * Builds the public URL for a posted video on its platform.
 *
 * Returns `null` for unknown platforms so callers can hide the link rather
 * than render a broken one.
 */
export function getPlatformPostUrl(
  platform: string,
  platformPostId: string,
  username: string,
): string | null {
  const p = platform.toUpperCase();
  if (p === "INSTAGRAM") {
    return `https://www.instagram.com/reel/${platformPostId}/`;
  }
  if (p === "TIKTOK") {
    return `https://www.tiktok.com/@${username}/video/${platformPostId}`;
  }
  if (p === "YOUTUBE") {
    return `https://youtu.be/${platformPostId}`;
  }
  if (p === "FACEBOOK") {
    // We publish FB video as Reels (PFM placement: "reels"); the canonical
    // public URL is facebook.com/reel/{video-id}.
    return `https://www.facebook.com/reel/${platformPostId}`;
  }
  return null;
}

/** Per-platform icon tint + badge background, generic across all 3 platforms. */
export interface PlatformStyle {
  iconClass: string;
  badgeClass: string;
}

export function platformStyles(platform: string): PlatformStyle {
  const p = platform.toUpperCase();
  if (p === "INSTAGRAM") {
    return {
      iconClass: "text-blue-400",
      badgeClass: "bg-blue-500/10 border border-blue-500/20",
    };
  }
  if (p === "YOUTUBE") {
    return {
      iconClass: "text-red-500",
      badgeClass: "bg-red-500/10 border border-red-500/20",
    };
  }
  if (p === "FACEBOOK") {
    // Facebook brand blue — deeper than Instagram's blue-400 tint so the
    // two badges stay visually distinct side by side.
    return {
      iconClass: "text-blue-600",
      badgeClass: "bg-blue-600/10 border border-blue-600/20",
    };
  }
  // TikTok (and any unknown platform) — neutral styling.
  return {
    iconClass: "text-themed-muted",
    badgeClass: "bg-white/10 border border-white/20",
  };
}
