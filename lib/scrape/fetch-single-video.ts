/**
 * Single-video metadata fetch.
 *
 * Given a pasted TikTok / Instagram / YouTube post URL, parse the platform +
 * video id, then fetch lightweight metadata (caption, thumbnail, counts):
 *
 *   - **Instagram**: RapidAPI (same provider as the v2 trend-ingest) FIRST.
 *     IG's oEmbed is auth-gated. yt-dlp is a last resort ONLY on the Railway
 *     worker / local (never on Vercel — no binary → `spawn yt-dlp ENOENT`).
 *     The paste-link attach route runs on Vercel, so RapidAPI is the only
 *     path that can succeed there.
 *   - **TikTok**: RapidAPI tiktok-api23's `/api/post/detail` FIRST (via
 *     `lib/scrape/tiktok-inspiration.ts#fetchTikTokPostDetailViaRapidApi`),
 *     then oEmbed as a last resort for short links it can't resolve (no
 *     numeric video id to query by). NEVER yt-dlp / `getYtDlpProxyArg` —
 *     owner ruling 2026-07-25: "for tiktok scraping I dont need the backup
 *     with the proxy get rid it if for all cases and just use rapidapi." The
 *     TikTok byte-mirror path (`lib/inspiration/video-mirror.ts`) made the
 *     same change for the same reason; this is the single-video-metadata
 *     analog of that fix, so no TikTok code path anywhere still depends on
 *     yt-dlp or `SCRAPE_PROXY_URL`/`SCRAPE_PROXY_URLS`.
 *   - **YouTube**: oEmbed FIRST, then yt-dlp for the full picture (counts +
 *     postedAt) — same `canSpawnYtDlp()` gate as Instagram's last resort:
 *     never spawn it on Vercel (`spawn yt-dlp ENOENT`). The owner's ruling
 *     was TikTok-specific and YouTube has no RapidAPI alternative in this
 *     codebase, so it keeps `fetchViaYtDlp` (and therefore
 *     `getYtDlpProxyArg`) as its fallback — just gated the same way IG's is.
 *
 * Used by the example-video worker — NOT a full-profile scrape. Runs on the
 * Railway worker to avoid Vercel IP blocks.
 */
import { execFile } from "child_process";
import { fetchInstagramPostViaRapidApi } from "./instagram-inspiration";
import { fetchTikTokPostDetailViaRapidApi } from "./tiktok-inspiration";
import {
  Looter2BudgetExhaustedError,
  type Looter2Tier,
} from "./looter2-budget";
import { extractTikTokHandle } from "@/lib/platform-display";

/**
 * True when this process can reasonably spawn `yt-dlp`.
 *
 * Vercel serverless never ships the binary (`spawn yt-dlp ENOENT`). The
 * Railway scrape worker installs it at boot (worker/scrape.ts). Local
 * and worker environments leave `VERCEL` unset, so yt-dlp remains a
 * last-resort fallback there.
 */
function canSpawnYtDlp(): boolean {
  return !process.env.VERCEL;
}

export type VideoPlatform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE";

export interface ParsedVideoUrl {
  platform: VideoPlatform;
  /** Platform video id when extractable from the URL (TikTok / YouTube). */
  platformVideoId: string | null;
  /** Normalized canonical URL safe to hand to oEmbed / yt-dlp. */
  normalizedUrl: string;
}

/**
 * The video's real author, when recoverable from the fetch response.
 * INSTAGRAM populates this from the RapidAPI `/post?url=` `owner` object;
 * TIKTOK populates `username` from the permalink's `@handle` (the API
 * response carries no reliably-real handle, only a display name); YOUTUBE
 * and every oEmbed/yt-dlp fallback path leave this `null` — they don't
 * carry author identity. See lib/posts/reference-from-url.ts, which uses
 * this to find-or-create the pasted-reference's PublicCreator under the
 * REAL handle instead of a synthetic `ref:<platform>:<id>` one whenever
 * one is recoverable.
 */
export interface SingleVideoAuthor {
  username: string;
  displayName: string | null;
  profilePicUrl: string | null;
  platformUserId: string | null;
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
  /** The video's real author, when recoverable — see {@link SingleVideoAuthor}. */
  author?: SingleVideoAuthor | null;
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
 * As of 2026-07-25, the ONLY remaining caller of this is `fetchViaYtDlp`
 * below, for YOUTUBE. Every TikTok code path (this file's own
 * `fetchTikTokSingleVideo` branch, and the inspiration video mirror —
 * see `lib/inspiration/video-mirror.ts`) now resolves via RapidAPI instead;
 * `lib/inspiration/tiktok-video-source.ts` (the module this doc comment used
 * to reference as a second caller) was deleted along with that change —
 * owner ruling: "for tiktok scraping I dont need the backup with the proxy
 * get rid it if for all cases and just use rapidapi." `SCRAPE_PROXY_URL` /
 * `SCRAPE_PROXY_URLS` stay defined (YouTube + Instagram's own yt-dlp last
 * resort in `fetchInstagramSingleVideo` below still read them via this
 * function), but TikTok must never reach this again.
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
 *   returns nothing usable, falls back to oEmbed → yt-dlp ONLY when the
 *   binary can exist (worker/local). On Vercel (`process.env.VERCEL`),
 *   yt-dlp is skipped and the failure is reported without an ENOENT spawn.
 * - **TikTok**: tries tiktok-api23's `/api/post/detail` RapidAPI endpoint
 *   first (see `fetchTikTokSingleVideo` below); falls back to oEmbed ONLY
 *   (never yt-dlp) for short links it can't resolve by numeric id, or when
 *   RapidAPI is unavailable/exhausted.
 * - **YouTube**: oEmbed for fast caption + thumbnail, plus yt-dlp for counts
 *   / postedAt — yt-dlp is gated by the same `canSpawnYtDlp()` check as the
 *   Instagram path's last resort, so it is skipped (not spawned) on Vercel.
 *
 * Throws when the URL is unparseable or all fetch strategies fail — the
 * caller (worker) records the error on the row's `fetchError`.
 *
 * `options.tier` (PR-A item 5) — the looter2 budget tier for the Instagram
 * RapidAPI call, AND (as of 2026-07-25) the tiktok-api23 budget tier for the
 * TikTok RapidAPI call — `Looter2Tier` and `TikTokApi23Tier` are both the
 * literal union `"interactive" | "bulk"`, so the same value threads through
 * both budget gates unchanged. Defaults to "interactive" so user-triggered
 * callers (a pasted URL, an admin example-video fetch) are unaffected.
 * Cron/bulk callers (the metric-refresh worker's 1,000-call/day poll) MUST
 * pass `"bulk"` so they defer at the 80% daily-budget ceiling and leave
 * headroom for interactive scrapes — see lib/scrape/looter2-budget.ts /
 * lib/scrape/tiktok-api23-budget.ts. No-op for YouTube (no RapidAPI call).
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

  // ── TikTok: RapidAPI first, oEmbed-only fallback — NEVER yt-dlp ──
  if (parsed.platform === "TIKTOK") {
    return fetchTikTokSingleVideo(parsed, options);
  }

  // ── YouTube: oEmbed first, then yt-dlp for the full picture ──
  // yt-dlp is gated by canSpawnYtDlp() the same way the Instagram path is:
  // Vercel serverless never ships the binary (`spawn yt-dlp ENOENT`). This
  // branch used to call fetchViaYtDlp unconditionally — #1156 fixed the
  // Instagram path's Vercel ENOENT but left this one untouched, so a
  // paste-link attach for a YouTube URL on Vercel hit the identical failure
  // mode oEmbed-only IG used to.
  const ytdlpAllowed = canSpawnYtDlp();
  const oembed = await fetchViaOEmbed(parsed);

  let ytdlp: YtDlpResult | null = null;
  let ytdlpError: string | null = null;
  if (ytdlpAllowed) {
    try {
      ytdlp = await fetchViaYtDlp(parsed.normalizedUrl);
    } catch (err) {
      ytdlpError = err instanceof Error ? err.message : String(err);
    }
  }

  // If both strategies produced nothing usable, fail loudly — with a message
  // that tells "yt-dlp isn't available on this runtime" (Vercel) apart from
  // "yt-dlp ran and failed" (Railway/local), so a Vercel caller isn't told to
  // retry a link that can never work from there.
  if (!ytdlp && !oembed) {
    if (!ytdlpAllowed) {
      throw new Error(
        "Could not fetch YouTube video metadata (oEmbed returned nothing, and yt-dlp isn't available on this runtime). Try again in a moment, or paste a different YouTube link.",
      );
    }
    throw new Error(
      `Could not fetch YouTube video metadata${ytdlpError ? `: ${ytdlpError}` : ""}`,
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
    // YouTube's oEmbed/yt-dlp fetch carries no author identity.
    author: null,
  };
}

/**
 * TikTok-specific fetch chain — RapidAPI first, oEmbed-only fallback.
 *
 * NEVER calls `fetchViaYtDlp` — owner ruling 2026-07-25 removed every TikTok
 * route into yt-dlp/`SCRAPE_PROXY_URL` (see this module's top-of-file doc
 * comment). This is a strictly narrower fallback chain than Instagram's
 * (which still keeps yt-dlp as ITS last resort): a numeric `platformVideoId`
 * is required for the RapidAPI call, so short links
 * (`vm.tiktok.com`/`vt.tiktok.com`, where `parseVideoUrl` can't extract an
 * id) skip straight to oEmbed. oEmbed-only means no view/like/comment counts
 * and no `postedAt` for that degraded case — an accepted ceiling now that
 * there is no second engine behind it (mirrors the honest-failure posture
 * Step 4 of the video-mirror fix takes for playback).
 */
async function fetchTikTokSingleVideo(
  parsed: ParsedVideoUrl,
  options: { tier?: Looter2Tier } = {},
): Promise<SingleVideoMetadata> {
  // The real author handle for TikTok comes from the permalink, not the
  // API response: tiktok-api23's `/api/post/detail` only carries a display
  // NAME (`author.nickname`), not the account's actual `@handle` — the
  // permalink is the one reliable source (same rationale as
  // lib/platform-display.ts's own `extractTikTokHandle`, which this reuses
  // rather than re-deriving). Computed once and attached to EVERY return
  // path below (RapidAPI success and the oEmbed fallback) — a null result
  // (short link with no `@handle` in the URL) simply means no author is
  // recoverable, same as any other "can't recover it" case.
  const authorHandle = extractTikTokHandle(parsed.normalizedUrl);
  const author: SingleVideoAuthor | null = authorHandle
    ? {
        username: authorHandle,
        displayName: null,
        profilePicUrl: null,
        platformUserId: null,
      }
    : null;

  const apiKey = process.env.RAPIDAPI_KEY;
  if (apiKey && parsed.platformVideoId) {
    try {
      const rapid = await fetchTikTokPostDetailViaRapidApi(
        parsed.platformVideoId,
        apiKey,
        options.tier ?? "interactive",
      );
      if (rapid) {
        return {
          platform: "TIKTOK",
          platformVideoId: rapid.platformVideoId,
          caption: rapid.caption,
          thumbnailUrl: rapid.thumbnailUrl,
          viewCount: rapid.viewCount,
          likeCount: rapid.likeCount,
          commentCount: rapid.commentCount,
          postedAt: rapid.postedAt,
          author,
        };
      }
      console.warn(
        `[fetch-single-video] tiktok via rapidapi: empty result — falling back to oembed`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(
        `[fetch-single-video] tiktok via rapidapi: unexpected error (${msg}) — falling back to oembed`,
      );
    }
  } else if (!apiKey) {
    console.warn(
      `[fetch-single-video] tiktok: RAPIDAPI_KEY not configured — using oembed-only fallback`,
    );
  }

  // Fallback: oEmbed ONLY. No yt-dlp, no proxy, for any reason.
  const oembed = await fetchViaOEmbed(parsed);
  if (!oembed) {
    throw new Error(
      `Could not fetch TikTok video metadata${apiKey ? "" : " (no RAPIDAPI_KEY configured)"}`,
    );
  }
  return {
    platform: "TIKTOK",
    platformVideoId: parsed.platformVideoId,
    caption: oembed.caption,
    thumbnailUrl: oembed.thumbnailUrl,
    viewCount: 0,
    likeCount: 0,
    commentCount: 0,
    postedAt: null,
    author,
  };
}

/**
 * Instagram-specific fetch chain.
 *
 *   1. RapidAPI single-post endpoint (preferred — reliable, same provider
 *      the trend-ingest pipeline already uses). This is the ONLY path that
 *      works on Vercel serverless (the paste-link attach route runs there).
 *   2. oEmbed (skipped internally — IG oEmbed is auth-gated — but kept for
 *      consistency with the helper signature).
 *   3. yt-dlp as last resort — ONLY when the binary can exist (Railway
 *      worker / local). Never spawn it on Vercel: that always fails with
 *      `spawn yt-dlp ENOENT` and used to surface as the user-facing error
 *      after RapidAPI returned nothing.
 *
 * Phase logs include "instagram via rapidapi" / "instagram via yt-dlp" so
 * admin can see which path succeeded or failed from the row's fetchError.
 */
async function fetchInstagramSingleVideo(
  parsed: ParsedVideoUrl,
  options: { tier?: Looter2Tier } = {},
): Promise<SingleVideoMetadata> {
  const hasKey = Boolean(process.env.RAPIDAPI_KEY);
  const ytdlpAllowed = canSpawnYtDlp();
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
          author: rapid.owner
            ? {
                username: rapid.owner.username,
                displayName: rapid.owner.fullName,
                profilePicUrl: rapid.owner.profilePicUrl,
                platformUserId: rapid.owner.platformUserId,
              }
            : null,
        };
      }
      console.warn(
        `[fetch-single-video] instagram via rapidapi: empty result — ` +
          (ytdlpAllowed
            ? "falling back to oembed/yt-dlp"
            : "no yt-dlp on this runtime; failing closed"),
      );
    } catch (err) {
      // Budget exhaustion is a typed soft failure. On Vercel (no yt-dlp
      // binary), falling through to the block below would just trade it for
      // a doomed ENOENT spawn — fail fast there, but rethrow the ORIGINAL
      // typed error UN-WRAPPED (repo convention: lib/scrape/instagram-
      // inspiration.ts's resolveInstagramUserId catch, lib/scrape/looter2.ts's
      // classifyLooter2PostFetch catch) rather than flattening it into a
      // plain Error, so a caller checking `instanceof
      // Looter2BudgetExhaustedError` can still tell budget exhaustion apart
      // from a real failure.
      //
      // On the Railway worker / local, yt-dlp IS a real fallback — this used
      // to throw unconditionally here regardless of runtime, killing that
      // working fallback the moment the RapidAPI daily budget was hit.
      if (err instanceof Looter2BudgetExhaustedError) {
        if (!ytdlpAllowed) throw err;
        console.warn(
          `[fetch-single-video] instagram via rapidapi: budget exhausted — ` +
            "falling back to oembed/yt-dlp",
        );
      } else {
        // fetchInstagramPostViaRapidApi already swallows axios errors and
        // returns null; this catches any unexpected throw.
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(
          `[fetch-single-video] instagram via rapidapi: unexpected error (${msg}) — falling back`,
        );
      }
    }
  } else {
    console.warn(
      `[fetch-single-video] instagram: RAPIDAPI_KEY not configured — ` +
        (ytdlpAllowed
          ? "using oembed/yt-dlp fallback"
          : "no yt-dlp on this runtime; failing closed"),
    );
  }

  // Fallback path — IG oEmbed is a no-op (auth-gated). yt-dlp only runs
  // where the binary can exist (worker/local); never on Vercel.
  const oembed = await fetchViaOEmbed(parsed);
  let ytdlp: YtDlpResult | null = null;
  let ytdlpError: string | null = null;
  if (ytdlpAllowed) {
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
  }

  if (!ytdlp && !oembed) {
    if (!ytdlpAllowed) {
      throw new Error(
        hasKey
          ? "Could not fetch Instagram video metadata (RapidAPI returned no usable data). Try again in a moment, or paste a different Instagram link."
          : "Could not fetch Instagram video metadata (RAPIDAPI_KEY is not configured)",
      );
    }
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
    // Neither oEmbed nor yt-dlp carries author identity.
    author: null,
  };
}
