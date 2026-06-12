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
 * Builds the public URL for a posted video on its platform.
 *
 * A stored `permalinkUrl` (captured at sync time — IG Graph `permalink`, PFM
 * `platform_url`) ALWAYS wins over constructing: it is the platform's own
 * canonical URL. Without one, the URL is constructed per platform.
 *
 * Instagram special case: our stored `platformPostId` is usually the Graph
 * NUMERIC media id, which never resolves as `/reel/{id}/`. With no permalink,
 * only a shortcode-looking id constructs a reel URL; anything else falls back
 * to the creator's PROFILE page (still useful, never a dead link), or `null`
 * when there is no username either.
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
  const permalink = cleanPermalink(permalinkUrl);
  if (permalink) return permalink;

  const p = platform.toUpperCase();
  if (p === "INSTAGRAM") {
    if (looksLikeInstagramShortcode(platformPostId)) {
      return `https://www.instagram.com/reel/${platformPostId}/`;
    }
    // Numeric Graph media id (or a publish-path phantom ref) — a /reel/ URL
    // would be a KNOWN-DEAD link. Profile page or nothing.
    return getPlatformProfileUrl("INSTAGRAM", username);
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
