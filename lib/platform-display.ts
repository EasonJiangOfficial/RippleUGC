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
 * Normalizes a stored handle for URL building: trims whitespace and strips a
 * single leading "@" (handles are stored bare, but defensive against legacy
 * rows). Returns "" when nothing usable remains.
 */
function cleanUsername(username: string): string {
  return username.trim().replace(/^@/, "");
}

/**
 * True when an Instagram media id can be turned into a working
 * `instagram.com/reel/{id}/` URL — i.e. it LOOKS like a shortcode
 * (alphanumeric/`-`/`_`, with at least one letter). The Graph API's NUMERIC
 * media ids (e.g. 18354684430209500) are NOT shortcodes and 404 on
 * instagram.com, and publish-path phantom refs (`v_pub_url~…`) contain
 * characters no shortcode has — both must fall back instead.
 */
function looksLikeInstagramShortcode(id: string): boolean {
  return /^[A-Za-z0-9_-]+$/.test(id) && !/^\d+$/.test(id);
}

/**
 * Returns a stored permalink when it is a usable absolute http(s) URL,
 * otherwise null. Defensive: a sync bug or bad upstream value must never
 * turn into a `javascript:`/relative href on a user-facing link.
 */
function cleanPermalink(permalinkUrl: string | null | undefined): string | null {
  const trimmed = (permalinkUrl ?? "").trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return null;
}

/**
 * Builds the public URL for the VIDEO ITSELF on its platform, or `null` when
 * no working post URL can be produced — NEVER a profile-page substitute.
 *
 * A stored `permalinkUrl` (captured at sync time — IG Graph `permalink`, PFM
 * `platform_url`) ALWAYS wins over constructing: it is the platform's own
 * canonical URL. Without one, the URL is constructed per platform, and any
 * id that cannot construct a WORKING post URL yields `null`:
 *  - an empty id (a payload that didn't carry the external id),
 *  - a publish-path phantom ref (`v_pub_url~…` — no native id yet),
 *  - an Instagram NUMERIC Graph media id (never resolves as /reel/),
 *  - a TikTok row with no stored handle (`tiktok.com/@/video/…` is dead).
 *
 * Use this for affordances that PROMISE the post (e.g. clickable
 * thumbnails): a viewer expecting the video must never land on a profile.
 * {@link getPlatformPostUrl} keeps the IG profile fallback for surfaces
 * where "still useful, never dead" beats "exactly the video".
 */
export function getPlatformVideoUrl(
  platform: string,
  platformPostId: string,
  username: string,
  permalinkUrl?: string | null,
): string | null {
  const permalink = cleanPermalink(permalinkUrl);
  if (permalink) return permalink;

  // No id, or a publish-path phantom ref: nothing constructible — every
  // platform's URL would be dead (e.g. youtu.be/v_pub_url~…).
  if (!platformPostId || platformPostId.startsWith("v_pub_url")) return null;

  const p = platform.toUpperCase();
  if (p === "INSTAGRAM") {
    if (looksLikeInstagramShortcode(platformPostId)) {
      return `https://www.instagram.com/reel/${platformPostId}/`;
    }
    // Numeric Graph media id — a /reel/ URL would be a KNOWN-DEAD link, and
    // the profile page is NOT the video. No link.
    return null;
  }
  if (p === "TIKTOK") {
    // A TikTok permalink REQUIRES the handle — `tiktok.com/@/video/{id}` is a
    // broken URL, so a legacy row with no stored username gets no link at all
    // (callers render a non-link) instead of a dead one.
    const u = cleanUsername(username);
    if (!u) return null;
    return `https://www.tiktok.com/@${u}/video/${platformPostId}`;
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

/**
 * Builds the public URL for a posted video on its platform.
 *
 * Same permalink-first construction as {@link getPlatformVideoUrl}, with ONE
 * extra rung: an Instagram row whose id can't make a working /reel/ URL
 * (NUMERIC Graph media id, phantom ref) falls back to the creator's PROFILE
 * page (still useful, never a dead link), or `null` when there is no
 * username either.
 *
 * Returns `null` for unknown platforms so callers can hide the link rather
 * than render a broken one.
 */
export function getPlatformPostUrl(
  platform: string,
  platformPostId: string,
  username: string,
  permalinkUrl?: string | null,
): string | null {
  const videoUrl = getPlatformVideoUrl(
    platform,
    platformPostId,
    username,
    permalinkUrl,
  );
  if (videoUrl) return videoUrl;
  if (platform.toUpperCase() === "INSTAGRAM") {
    return getPlatformProfileUrl("INSTAGRAM", username);
  }
  return null;
}

/**
 * Builds the public PROFILE (account) URL for a creator handle on its
 * platform — the account-level companion to {@link getPlatformPostUrl}.
 *
 * Returns `null` for unknown platforms or an empty/blank handle so callers
 * can render a non-link rather than a broken one.
 */
export function getPlatformProfileUrl(
  platform: string,
  username: string,
): string | null {
  const u = cleanUsername(username);
  if (!u) return null;
  const p = platform.toUpperCase();
  if (p === "INSTAGRAM") {
    return `https://www.instagram.com/${u}/`;
  }
  if (p === "TIKTOK") {
    return `https://www.tiktok.com/@${u}`;
  }
  if (p === "YOUTUBE") {
    return `https://www.youtube.com/@${u}`;
  }
  if (p === "FACEBOOK") {
    return `https://www.facebook.com/${u}`;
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
