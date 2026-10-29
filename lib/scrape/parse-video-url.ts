/**
 * Pasted video URL → platform + video id. PURE: no Node built-ins, no network,
 * no Prisma, so the browser runs the same rule the server does.
 *
 * The reference picker calls it before a pasted link is accepted, and
 * `lib/posts/reference-from-url.ts` calls it (through the re-export in
 * `fetch-single-video.ts`) before it scrapes. One parser, so a link the picker
 * accepts is a link the attach route accepts.
 */

export type VideoPlatform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE";

export interface ParsedVideoUrl {
  platform: VideoPlatform;
  /** Platform video id when extractable from the URL (TikTok / YouTube). */
  platformVideoId: string | null;
  /** Normalized canonical URL safe to hand to oEmbed / yt-dlp. */
  normalizedUrl: string;
}

/**
 * Parse a pasted post URL into platform + video id. Returns null when the URL
 * is not a recognized TikTok / Instagram / YouTube video URL.
 *
 * Recognized forms:
 *   - https://www.tiktok.com/@user/video/1234567890
 *   - https://vm.tiktok.com/ZMabc123/        (short link — id not extractable)
 *   - https://www.instagram.com/reel/ABC123/
 *   - https://www.instagram.com/p/ABC123/
 *   - https://youtube.com/shorts/ABC123
 *   - https://www.youtube.com/watch?v=ABC123
 *   - https://youtu.be/ABC123
 */
export function parseVideoUrl(input: string): ParsedVideoUrl | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return null;

  const host = url.hostname.toLowerCase().replace(/^www\./, "");

  // ── TikTok ──
  if (host === "tiktok.com" || host.endsWith(".tiktok.com")) {
    const videoMatch = url.pathname.match(/\/video\/(\d+)/);
    if (videoMatch) {
      return {
        platform: "TIKTOK",
        platformVideoId: videoMatch[1],
        normalizedUrl: `https://www.tiktok.com${url.pathname}`,
      };
    }
    // Short links — only the dedicated short-link subdomains. The id is
    // resolved later by yt-dlp. Restricting to vm/vt avoids mislabeling
    // arbitrary single-segment paths on the main domain (e.g.
    // tiktok.com/discover) as videos.
    const isShortLinkHost =
      host === "vm.tiktok.com" || host === "vt.tiktok.com";
    if (isShortLinkHost && /^\/[\w-]+\/?$/.test(url.pathname)) {
      return {
        platform: "TIKTOK",
        platformVideoId: null,
        normalizedUrl: trimmed,
      };
    }
    return null;
  }

  // ── Instagram ──
  if (host === "instagram.com" || host.endsWith(".instagram.com")) {
    const igMatch = url.pathname.match(/\/(reel|reels|p|tv)\/([\w-]+)/);
    if (igMatch) {
      const kind = igMatch[1] === "reels" ? "reel" : igMatch[1];
      return {
        platform: "INSTAGRAM",
        platformVideoId: igMatch[2],
        normalizedUrl: `https://www.instagram.com/${kind}/${igMatch[2]}/`,
      };
    }
    return null;
  }

  // ── YouTube ──
  if (
    host === "youtube.com" ||
    host.endsWith(".youtube.com") ||
    host === "youtu.be"
  ) {
    if (host === "youtu.be") {
      const id = url.pathname.replace(/^\/+/, "").split("/")[0];
      if (id) {
        return {
          platform: "YOUTUBE",
          platformVideoId: id,
          normalizedUrl: `https://www.youtube.com/watch?v=${id}`,
        };
      }
      return null;
    }
    const shortsMatch = url.pathname.match(/\/shorts\/([\w-]+)/);
    if (shortsMatch) {
      return {
        platform: "YOUTUBE",
        platformVideoId: shortsMatch[1],
        normalizedUrl: `https://www.youtube.com/shorts/${shortsMatch[1]}`,
      };
    }
    const v = url.searchParams.get("v");
    if (v) {
      return {
        platform: "YOUTUBE",
        platformVideoId: v,
        normalizedUrl: `https://www.youtube.com/watch?v=${v}`,
      };
    }
    return null;
  }

  return null;
}
