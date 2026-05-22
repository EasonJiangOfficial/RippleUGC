/**
 * Platform display helpers — public post URLs and per-platform styling.
 *
 * Generic across all 3 supported platforms (Instagram / TikTok / YouTube).
 * A YouTube post must NOT fall through to TikTok styling or a null URL —
 * that was the "video cards don't show YouTube" bug class.
 */

export type SupportedPlatform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE";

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
  // TikTok (and any unknown platform) — neutral styling.
  return {
    iconClass: "text-themed-muted",
    badgeClass: "bg-white/10 border border-white/20",
  };
}
