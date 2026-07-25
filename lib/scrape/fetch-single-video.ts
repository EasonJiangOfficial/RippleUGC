/**
 * Single-video metadata fetch.
 *
 * Given a pasted TikTok / Instagram / YouTube post URL, parse the platform +
 * video id, then fetch lightweight metadata (caption, thumbnail, counts):
 *
 *   - **Instagram**: RapidAPI (same provider as the v2 trend-ingest) FIRST,
 *     then oEmbed → yt-dlp fallback. IG's oEmbed is auth-gated and yt-dlp is
 *     fragile against Meta's bot detection, so RapidAPI is the reliable path.
 *   - **TikTok / YouTube**: oEmbed FIRST (fast caption + thumbnail), then
 *     yt-dlp for the full picture (counts + postedAt).
 *
 * Used by the example-video worker — NOT a full-profile scrape. Runs on the
 * Railway worker to avoid Vercel IP blocks.
 */
import { execFile } from "child_process";
import { fetchInstagramPostViaRapidApi } from "./instagram-inspiration";
import type { Looter2Tier } from "./looter2-budget";

export type VideoPlatform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE";

export interface ParsedVideoUrl {
  platform: VideoPlatform;
  /** Platform video id when extractable from the URL (TikTok / YouTube). */
  platformVideoId: string | null;
  /** Normalized canonical URL safe to hand to oEmbed / yt-dlp. */
  normalizedUrl: string;
}

export interface SingleVideoMetadata {
  platform: VideoPlatform;
  platformVideoId: string | null;
  caption: string | null;
  thumbnailUrl: string | null;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: Date | null;
}

// ─── URL parsing ────────────────────────────────────────────────────────────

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

// ─── oEmbed ─────────────────────────────────────────────────────────────────

interface OEmbedResult {
  caption: string | null;
  thumbnailUrl: string | null;
}

/** Fetch caption + thumbnail via the platform oEmbed endpoint. */
async function fetchViaOEmbed(
  parsed: ParsedVideoUrl,
): Promise<OEmbedResult | null> {
  let endpoint: string | null = null;
  if (parsed.platform === "TIKTOK") {
    endpoint = `https://www.tiktok.com/oembed?url=${encodeURIComponent(parsed.normalizedUrl)}`;
  } else if (parsed.platform === "YOUTUBE") {
    endpoint = `https://www.youtube.com/oembed?url=${encodeURIComponent(parsed.normalizedUrl)}&format=json`;
  }
  // Instagram's oEmbed requires an app token — skip, rely on yt-dlp.
  if (!endpoint) return null;

  try {
    const res = await fetch(endpoint, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; RippleUGC/1.0)" },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      title?: string;
      thumbnail_url?: string;
    };
    return {
      caption: data.title ?? null,
      thumbnailUrl: data.thumbnail_url ?? null,
    };
  } catch {
    return null;
  }
}

// ─── yt-dlp ─────────────────────────────────────────────────────────────────

/**
 * First configured proxy URL (if any) — passed to yt-dlp's --proxy flag.
 *
 * Exported so the inspiration video mirror
 * (`lib/inspiration/tiktok-video-source.ts`) reuses the SAME env convention
 * rather than re-deriving it. That matters more for the mirror than it does
 * here: the Railway worker is a datacenter IP, and TikTok blocks those far
 * harder than the residential IP this path was originally proven against, so
 * the two call sites must never drift on which proxy they use.
 */
export function getYtDlpProxyArg(): string[] {
  const single = process.env.SCRAPE_PROXY_URL?.trim();
  const multi = process.env.SCRAPE_PROXY_URLS?.trim();
  const proxy = single || multi?.split(",")[0]?.trim();
  return proxy ? ["--proxy", proxy] : [];
}

interface YtDlpResult {
  platformVideoId: string | null;
  caption: string | null;
  thumbnailUrl: string | null;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: Date | null;
}

/** Fetch full single-video metadata via yt-dlp's --dump-single-json. */
function fetchViaYtDlp(normalizedUrl: string): Promise<YtDlpResult> {
  return new Promise((resolve, reject) => {
    execFile(
      "yt-dlp",
      [
        "--dump-single-json",
        "--no-warnings",
        "--no-playlist",
        ...getYtDlpProxyArg(),
        normalizedUrl,
      ],
      { maxBuffer: 20 * 1024 * 1024, timeout: 60_000 },
      (err, stdout) => {
        if (err) {
          return reject(new Error(`yt-dlp error: ${err.message}`));
        }
        try {
          const item = JSON.parse(stdout.trim());
          resolve({
            platformVideoId: item.id ? String(item.id) : null,
            caption: item.title ?? item.description ?? null,
            thumbnailUrl:
              item.thumbnail ?? item.thumbnails?.slice(-1)?.[0]?.url ?? null,
            viewCount: Number(item.view_count ?? 0),
            likeCount: Number(item.like_count ?? 0),
            commentCount: Number(item.comment_count ?? 0),
            postedAt:
              typeof item.timestamp === "number"
                ? new Date(item.timestamp * 1000)
                : null,
          });
        } catch (parseErr) {
          reject(
            new Error(
              `yt-dlp output parse failed: ${
                parseErr instanceof Error ? parseErr.message : "unknown"
              }`,
            ),
          );
        }
      },
    );
  });
}

// ─── Public API ─────────────────────────────────────────────────────────────

/**
 * Fetch metadata for a single video URL.
 *
 * - **Instagram**: tries the RapidAPI provider first (the same one the v2
 *   trend-ingest pipeline uses). If `RAPIDAPI_KEY` is missing or the call
 *   returns nothing usable, falls back to oEmbed → yt-dlp.
 * - **TikTok / YouTube**: oEmbed for fast caption + thumbnail, plus yt-dlp
 *   for counts / postedAt. Unchanged from the previous behavior.
 *
 * Throws when the URL is unparseable or all fetch strategies fail — the
 * caller (worker) records the error on the row's `fetchError`.
 *
 * `options.tier` (PR-A item 5) — the looter2 budget tier for the Instagram
 * RapidAPI call. Defaults to "interactive" (the looter2 gate's own default)
 * so user-triggered callers (a pasted URL, an admin example-video fetch) are
 * unaffected. Cron/bulk callers (the metric-refresh worker's 1,000-call/day
 * poll) MUST pass `"bulk"` so they defer at the 80% daily-budget ceiling and
 * leave headroom for interactive scrapes — see lib/scrape/looter2-budget.ts.
 * No-op for TikTok/YouTube (they don't call looter2 at all).
 */
export async function fetchSingleVideo(
  rawUrl: string,
  options: { tier?: Looter2Tier } = {},
): Promise<SingleVideoMetadata> {
  const parsed = parseVideoUrl(rawUrl);
  if (!parsed) {
    throw new Error(
      "Unrecognized video URL. Paste a TikTok, Instagram, or YouTube link",
    );
  }

  // ── Instagram: RapidAPI first, oEmbed/yt-dlp as fallback ──
  if (parsed.platform === "INSTAGRAM") {
    return fetchInstagramSingleVideo(parsed, options);
  }

  // ── TikTok / YouTube: existing oEmbed + yt-dlp path ──
  const oembed = await fetchViaOEmbed(parsed);

  let ytdlp: YtDlpResult | null = null;
  let ytdlpError: string | null = null;
  try {
    ytdlp = await fetchViaYtDlp(parsed.normalizedUrl);
  } catch (err) {
    ytdlpError = err instanceof Error ? err.message : String(err);
  }

  // If both strategies produced nothing usable, fail loudly.
  if (!ytdlp && !oembed) {
    throw new Error(
      `Could not fetch video metadata${ytdlpError ? `: ${ytdlpError}` : ""}`,
    );
  }

  return {
    platform: parsed.platform,
    platformVideoId:
      ytdlp?.platformVideoId ?? parsed.platformVideoId ?? null,
    caption: ytdlp?.caption ?? oembed?.caption ?? null,
    thumbnailUrl: ytdlp?.thumbnailUrl ?? oembed?.thumbnailUrl ?? null,
    viewCount: ytdlp?.viewCount ?? 0,
    likeCount: ytdlp?.likeCount ?? 0,
    commentCount: ytdlp?.commentCount ?? 0,
    postedAt: ytdlp?.postedAt ?? null,
  };
}

/**
 * Instagram-specific fetch chain.
 *
 *   1. RapidAPI single-post endpoint (preferred — reliable, same provider
 *      the trend-ingest pipeline already uses).
 *   2. oEmbed (skipped internally — IG oEmbed is auth-gated — but kept for
 *      consistency with the helper signature).
 *   3. yt-dlp as last resort (fragile against Meta's bot detection but worth
 *      a shot when RapidAPI is unavailable or returns nothing).
 *
 * Phase logs include "instagram via rapidapi" / "instagram via yt-dlp" so
 * admin can see which path succeeded or failed from the row's fetchError.
 */
async function fetchInstagramSingleVideo(
  parsed: ParsedVideoUrl,
  options: { tier?: Looter2Tier } = {},
): Promise<SingleVideoMetadata> {
  const hasKey = Boolean(process.env.RAPIDAPI_KEY);
  if (hasKey) {
    console.log(
      `[fetch-single-video] instagram via rapidapi: ${parsed.normalizedUrl}`,
    );
    try {
      const rapid = await fetchInstagramPostViaRapidApi(
        parsed.normalizedUrl,
        options,
      );
      if (rapid) {
        console.log(
          `[fetch-single-video] instagram via rapidapi: OK (${parsed.normalizedUrl})`,
        );
        return {
          platform: "INSTAGRAM",
          platformVideoId: rapid.platformVideoId ?? parsed.platformVideoId ?? null,
          caption: rapid.caption,
          thumbnailUrl: rapid.thumbnailUrl,
          viewCount: rapid.viewCount,
          likeCount: rapid.likeCount,
          commentCount: rapid.commentCount,
          postedAt: rapid.postedAt,
        };
      }
      console.warn(
        `[fetch-single-video] instagram via rapidapi: empty result — falling back to oembed/yt-dlp`,
      );
    } catch (err) {
      // fetchInstagramPostViaRapidApi already swallows axios errors and returns
      // null; this catches any unexpected throw.
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(
        `[fetch-single-video] instagram via rapidapi: unexpected error (${msg}) — falling back`,
      );
    }
  } else {
    console.warn(
      `[fetch-single-video] instagram: RAPIDAPI_KEY not configured — using oembed/yt-dlp fallback`,
    );
  }

  // Fallback path — same chain TikTok/YouTube use.
  const oembed = await fetchViaOEmbed(parsed);
  let ytdlp: YtDlpResult | null = null;
  let ytdlpError: string | null = null;
  try {
    console.log(
      `[fetch-single-video] instagram via yt-dlp: ${parsed.normalizedUrl}`,
    );
    ytdlp = await fetchViaYtDlp(parsed.normalizedUrl);
  } catch (err) {
    ytdlpError = err instanceof Error ? err.message : String(err);
    console.warn(
      `[fetch-single-video] instagram via yt-dlp failed: ${ytdlpError}`,
    );
  }

  if (!ytdlp && !oembed) {
    const reason = hasKey
      ? "rapidapi returned no data and yt-dlp/oembed failed"
      : "no RAPIDAPI_KEY configured and yt-dlp/oembed failed";
    throw new Error(
      `Could not fetch Instagram video metadata (${reason}${ytdlpError ? `: ${ytdlpError}` : ""})`,
    );
  }

  return {
    platform: "INSTAGRAM",
    platformVideoId:
      ytdlp?.platformVideoId ?? parsed.platformVideoId ?? null,
    caption: ytdlp?.caption ?? oembed?.caption ?? null,
    thumbnailUrl: ytdlp?.thumbnailUrl ?? oembed?.thumbnailUrl ?? null,
    viewCount: ytdlp?.viewCount ?? 0,
    likeCount: ytdlp?.likeCount ?? 0,
    commentCount: ytdlp?.commentCount ?? 0,
    postedAt: ytdlp?.postedAt ?? null,
  };
}
