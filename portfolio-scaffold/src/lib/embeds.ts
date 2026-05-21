/**
 * URL → embed helper.
 *
 * Turns a TikTok / Instagram / YouTube video URL (the strings in
 * `brief.form.exampleVideoUrls`) into an embeddable iframe descriptor. The
 * VideoGrid component renders the result.
 *
 * Static-site safe: pure functions, no network, no runtime deps. All embeds
 * use each platform's official `<iframe>` embed endpoint so nothing depends on
 * a platform SDK script.
 */

export type EmbedPlatform = "tiktok" | "instagram" | "youtube" | "unknown";

export interface VideoEmbed {
  platform: EmbedPlatform;
  /** The iframe `src`, or null when the URL could not be parsed. */
  embedUrl: string | null;
  /** Original URL — used as the fallback link when `embedUrl` is null. */
  originalUrl: string;
  /** Aspect ratio class hint: vertical (9:16) or widescreen (16:9). */
  orientation: "vertical" | "wide";
  /** Human label for accessibility / fallback link text. */
  label: string;
}

/** Detect the platform from a raw URL. */
export function detectPlatform(url: string): EmbedPlatform {
  const u = url.toLowerCase();
  if (u.includes("tiktok.com")) return "tiktok";
  if (u.includes("instagram.com")) return "instagram";
  if (u.includes("youtube.com") || u.includes("youtu.be")) return "youtube";
  return "unknown";
}

/** Extract a TikTok numeric video id from a /video/<id> URL. */
function tiktokVideoId(url: string): string | null {
  const match = url.match(/\/video\/(\d+)/);
  return match ? match[1] : null;
}

/** Extract an Instagram shortcode from a /reel/<code> or /p/<code> URL. */
function instagramShortcode(url: string): string | null {
  const match = url.match(/instagram\.com\/(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/);
  return match ? match[1] : null;
}

/** Extract a YouTube video id from any common YouTube URL form. */
function youtubeVideoId(url: string): string | null {
  const patterns = [
    /[?&]v=([A-Za-z0-9_-]{11})/,
    /youtu\.be\/([A-Za-z0-9_-]{11})/,
    /youtube\.com\/(?:embed|shorts|v)\/([A-Za-z0-9_-]{11})/,
  ];
  for (const p of patterns) {
    const m = url.match(p);
    if (m) return m[1];
  }
  return null;
}

/**
 * Build a `VideoEmbed` for a single URL. Always returns a descriptor — when
 * the URL cannot be parsed, `embedUrl` is null and VideoGrid renders a
 * thumbnail-style link card instead of an iframe.
 */
export function toEmbed(url: string): VideoEmbed {
  const platform = detectPlatform(url);

  if (platform === "tiktok") {
    const id = tiktokVideoId(url);
    return {
      platform,
      embedUrl: id ? `https://www.tiktok.com/embed/v2/${id}` : null,
      originalUrl: url,
      orientation: "vertical",
      label: "TikTok video",
    };
  }

  if (platform === "instagram") {
    const code = instagramShortcode(url);
    return {
      platform,
      embedUrl: code ? `https://www.instagram.com/p/${code}/embed/` : null,
      originalUrl: url,
      orientation: "vertical",
      label: "Instagram reel",
    };
  }

  if (platform === "youtube") {
    const id = youtubeVideoId(url);
    const isShort = url.toLowerCase().includes("/shorts/");
    return {
      platform,
      embedUrl: id ? `https://www.youtube-nocookie.com/embed/${id}` : null,
      originalUrl: url,
      orientation: isShort ? "vertical" : "wide",
      label: "YouTube video",
    };
  }

  return {
    platform: "unknown",
    embedUrl: null,
    originalUrl: url,
    orientation: "wide",
    label: "Watch video",
  };
}

/** Map a list of raw URLs to embed descriptors, dropping empty strings. */
export function toEmbeds(urls: readonly string[]): VideoEmbed[] {
  return urls.filter((u) => u.trim().length > 0).map(toEmbed);
}
