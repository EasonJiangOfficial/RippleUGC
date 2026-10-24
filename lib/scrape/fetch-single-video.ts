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
 *     analog of that fix.
 *
 *     ⚠️ CORRECTION (2026-08-21): this comment used to end "so no TikTok code
 *     path anywhere still depends on yt-dlp or `SCRAPE_PROXY_URL`". That was
 *     WRONG, and it cost a production outage. The purge missed
 *     `lib/transcription.ts#downloadViaYtDlp`, which was the ONLY byte source
 *     a pasted TikTok link had for transcription (TikTok rows deliberately
 *     carry no `mediaUrl`), so every TikTok transcript failed with "Could not
 *     download the video for transcription" until 2026-08-21 put the RapidAPI
 *     rung in front of it. yt-dlp SURVIVES there as a last rung for
 *     Instagram/YouTube and for local runs on a residential IP — so if you
 *     are purging TikTok/yt-dlp coupling again, that is the file to read, and
 *     the rule is "RapidAPI first for TikTok", not "delete yt-dlp".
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
import { redactLogText } from "@/lib/log-redact";
import { fetchInstagramPostViaRapidApiDetailed } from "./instagram-inspiration";
import { fetchTikTokPostDetailViaRapidApi } from "./tiktok-inspiration";
import {
  Looter2PaymentRequiredError,
  Looter2RateLimitError,
} from "./looter2";
import {
  Looter2BudgetExhaustedError,
  type Looter2Tier,
} from "./looter2-budget";
import { extractTikTokHandle } from "@/lib/platform-display";

// ─── Instagram failure modes ────────────────────────────────────────────────

/**
 * WHY these are distinguished at all.
 *
 * Every one of these used to reach the user as the SAME sentence: "…(RapidAPI
 * returned no usable data). Try again in a moment, or paste a different
 * Instagram link." Both suggestions in it are wrong for most of these modes —
 * retrying can NEVER clear a 402 or a deleted post, and a different link can
 * never clear a 402, a 429, or a timeout. The message was not merely vague; it
 * sent the user to do work that provably cannot succeed, while the real cause
 * (billing, throttle, dead endpoint, dead post) had already been computed one
 * or two frames down the stack and thrown away.
 */
export type InstagramFetchFailureMode =
  /** RapidAPI HTTP 402 — the PLAN is exhausted or unpaid. Owner-only fix. */
  | "provider-payment-required"
  /** RapidAPI HTTP 429 — provider throttle. Clears on its own. */
  | "provider-rate-limited"
  /** The provider accepted the request and never answered inside TIMEOUT_MS. */
  | "provider-timeout"
  /** Provider 5xx / socket error / open circuit breaker. */
  | "provider-unavailable"
  /** Instagram's own `status: false` — deleted, private, or age-restricted. */
  | "post-gone"
  /** A body came back, but with nothing usable in it. */
  | "empty-payload"
  /** `RAPIDAPI_KEY` absent — a deploy misconfiguration, not a user problem. */
  | "no-api-key";

/**
 * Per-mode user-facing copy. Deliberately says only what is TRUE about what
 * the user can do next:
 *
 *   mode                       retry helps?   different link helps?
 *   ────────────────────────────────────────────────────────────────
 *   provider-payment-required        no                 no
 *   provider-rate-limited           yes                 no
 *   provider-timeout                yes                 no
 *   provider-unavailable            yes                 no
 *   post-gone                        no                yes
 *   empty-payload                   yes                yes
 *
 * The 402 copy states the situation and the fact that the user cannot fix it,
 * WITHOUT naming the provider, the plan, or the billing state — a creator
 * should never be shown our vendor's invoice status.
 */
const INSTAGRAM_FAILURE_COPY: Record<InstagramFetchFailureMode, string> = {
  "provider-payment-required":
    "Instagram video lookups are paused on our side right now. This isn't a " +
    "problem with your link: trying again or pasting a different one won't " +
    "help until we've restored it. The team has been notified.",
  "provider-rate-limited":
    "Instagram is limiting how fast we can look up videos right now. Wait a " +
    "minute and try the same link again; a different link won't help.",
  "provider-timeout":
    "Instagram took too long to respond. Try the same link again in a moment" +
    "; a different link won't help.",
  "provider-unavailable":
    "Instagram video lookups are having trouble right now. Try the same link " +
    "again in a moment; a different link won't help.",
  "post-gone":
    "Instagram says that post isn't available: it may have been deleted, or " +
    "it may be private or age-restricted. Trying again won't help; paste a " +
    "different Instagram link.",
  // Keeps the legacy "(RapidAPI returned no usable data)" phrasing: this is
  // the one mode where BOTH suggestions are genuinely fair, so the original
  // sentence was already correct here — and only here.
  "empty-payload":
    "Could not fetch Instagram video metadata (RapidAPI returned no usable " +
    "data). Try again in a moment, or paste a different Instagram link.",
  "no-api-key":
    "Could not fetch Instagram video metadata (RAPIDAPI_KEY is not configured)",
};

/**
 * An Instagram single-video fetch that failed, carrying BOTH the user-safe
 * copy and the operator-facing detail.
 *
 * `userMessage` is what a creator may see and is ALWAYS the per-mode copy
 * above — never a provider string, never a billing state. `message` defaults
 * to the same text (so a caller that naively surfaces `err.message`, like
 * app/api/posts/[id]/reference-video/from-url/route.ts's 422, is safe by
 * default rather than by remembering) but may be overridden with a technical
 * string on operator-facing paths such as the worker's `fetchError` column.
 *
 * `status` is mirrored onto the object so `lib/scrape/scrape-alert-severity.ts`
 * `httpStatusOf`'s STRUCTURAL check still classifies a wrapped 402 as
 * SCRAPE_PROVIDER_PAYMENT_REQUIRED rather than falling back to text matching.
 */
export class InstagramMetadataUnavailableError extends Error {
  readonly mode: InstagramFetchFailureMode;
  /** Copy that is always safe to render to a creator. */
  readonly userMessage: string;
  /** Operator-facing detail — never rendered to a creator. */
  readonly diagnostic: string;
  /** Present for provider HTTP failures (402 / 429). */
  readonly status?: number;

  constructor(
    mode: InstagramFetchFailureMode,
    diagnostic: string,
    options: {
      cause?: unknown;
      status?: number;
      /** Operator-facing `message`; `userMessage` is unaffected. */
      operatorMessage?: string;
    } = {},
  ) {
    super(options.operatorMessage ?? INSTAGRAM_FAILURE_COPY[mode], {
      cause: options.cause,
    });
    this.name = "InstagramMetadataUnavailableError";
    this.mode = mode;
    this.userMessage = INSTAGRAM_FAILURE_COPY[mode];
    this.diagnostic = diagnostic;
    if (options.status !== undefined) this.status = options.status;
  }

  /** True when telling the user to retry would be honest. */
  get retryable(): boolean {
    return this.mode !== "provider-payment-required" && this.mode !== "post-gone";
  }

  /** True when telling the user to try a DIFFERENT link would be honest. */
  get differentLinkHelps(): boolean {
    return this.mode === "post-gone" || this.mode === "empty-payload";
  }
}

/**
 * Map a looter2 `indeterminate` detail string onto a user-meaningful mode.
 * The detail vocabulary is produced by `classifyLooter2PostFetch`
 * (lib/scrape/looter2.ts) — keep the two in step.
 */
function modeFromLooter2Detail(detail: string): InstagramFetchFailureMode {
  if (detail === "no-api-key") return "no-api-key";
  if (detail === "provider-degraded") return "provider-unavailable";
  // axios sets ECONNABORTED on its own timeout; ETIMEDOUT comes from the OS.
  if (/^request-network:(ECONNABORTED|ETIMEDOUT)$/.test(detail)) {
    return "provider-timeout";
  }
  // Any other transport-level failure (reset, DNS) or a non-2xx status.
  if (/^request-(network|failed):/.test(detail)) return "provider-unavailable";
  // empty-payload / error-envelope:… / payload-error:… / error-payload:…
  return "empty-payload";
}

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
  platformVideoId: string | null;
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
      html?: string;
    };
    return {
      caption: data.title ?? null,
      thumbnailUrl: data.thumbnail_url ?? null,
      // TikTok's documented oEmbed markup includes data-video-id. Short
      // vm/vt links have no id in the input URL, so keep this numeric id for
      // the reference attach path after oEmbed resolves the link.
      platformVideoId: parsed.platform === "TIKTOK"
        ? data.html?.match(/\bdata-video-id=["'](\d+)["']/)?.[1] ?? null
        : null,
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
          // err.message is the whole command line, `--proxy http://user:pass@...` included.
          return reject(new Error(`yt-dlp error: ${redactLogText(err.message)}`));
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
    platformVideoId: parsed.platformVideoId ?? oembed.platformVideoId,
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

  // Why the RapidAPI rung failed, carried forward so the final throw below can
  // say something true instead of the one-size-fits-all "try again / try a
  // different link". Null until something actually fails.
  let failure: { mode: InstagramFetchFailureMode; diagnostic: string } | null =
    null;
  const fallbackNote = ytdlpAllowed
    ? "falling back to oembed/yt-dlp"
    : "no yt-dlp on this runtime; failing closed";

  if (hasKey) {
    console.log(
      `[fetch-single-video] instagram via rapidapi: ${parsed.normalizedUrl}`,
    );
    try {
      // The *Detailed variant makes the SAME single billed call as
      // fetchInstagramPostViaRapidApi — it just doesn't discard why it failed.
      const outcome = await fetchInstagramPostViaRapidApiDetailed(
        parsed.normalizedUrl,
        options,
      );
      if (outcome.kind === "ok") {
        const rapid = outcome.result;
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

      failure =
        outcome.kind === "confirmed-gone"
          ? { mode: "post-gone", diagnostic: `status:false ${outcome.detail}` }
          : outcome.kind === "no-usable-fields"
            ? { mode: "empty-payload", diagnostic: `no-usable-fields ${outcome.detail}` }
            : {
                mode: modeFromLooter2Detail(outcome.detail),
                diagnostic: outcome.detail,
              };
      console.warn(
        `[fetch-single-video] instagram via rapidapi: ${failure.mode} ` +
          `(${failure.diagnostic}) — ${fallbackNote}`,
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
      } else if (
        err instanceof Looter2PaymentRequiredError ||
        err instanceof Looter2RateLimitError
      ) {
        // Provider-side denials, newly TYPED on /post (see
        // classifyLooter2PostFetch). Handled exactly like budget exhaustion:
        // yt-dlp is a genuine second rung on the worker/local, so fall through
        // there — but on Vercel there is no second rung, and collapsing these
        // into the generic "no usable data" throw is precisely the bug this
        // change exists to kill.
        const mode: InstagramFetchFailureMode =
          err instanceof Looter2PaymentRequiredError
            ? "provider-payment-required"
            : "provider-rate-limited";
        if (!ytdlpAllowed) {
          throw new InstagramMetadataUnavailableError(mode, err.message, {
            cause: err,
            status: err.statusCode,
          });
        }
        failure = { mode, diagnostic: err.message };
        console.warn(
          `[fetch-single-video] instagram via rapidapi: ${mode} — ` +
            `${fallbackNote} (${err.message})`,
        );
      } else {
        // fetchInstagramPostViaRapidApiDetailed returns (rather than throws)
        // for every soft failure; this catches any unexpected throw.
        const msg = err instanceof Error ? err.message : String(err);
        failure = { mode: "provider-unavailable", diagnostic: msg };
        console.warn(
          `[fetch-single-video] instagram via rapidapi: unexpected error (${msg}) — falling back`,
        );
      }
    }
  } else {
    failure = { mode: "no-api-key", diagnostic: "RAPIDAPI_KEY not configured" };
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
    // Vercel — RapidAPI was the ONLY rung, so its failure IS the answer. This
    // is the throw that produced the owner's "(RapidAPI returned no usable
    // data). Try again in a moment…" toast for every mode indiscriminately.
    if (!ytdlpAllowed) {
      const mode = failure?.mode ?? (hasKey ? "empty-payload" : "no-api-key");
      throw new InstagramMetadataUnavailableError(
        mode,
        failure?.diagnostic ?? "no rapidapi outcome recorded",
      );
    }
    // Worker / local — every rung failed. Keep the multi-rung diagnostic in
    // the message (this path is operator-facing, not a user toast) but carry
    // the mode so callers can still branch on it.
    const reason = hasKey
      ? `rapidapi ${failure?.mode ?? "returned no data"} (${failure?.diagnostic ?? "n/a"}) and yt-dlp/oembed failed`
      : "no RAPIDAPI_KEY configured and yt-dlp/oembed failed";
    const diagnostic = `${reason}${ytdlpError ? `: ${ytdlpError}` : ""}`;
    throw new InstagramMetadataUnavailableError(
      failure?.mode ?? (hasKey ? "empty-payload" : "no-api-key"),
      diagnostic,
      {
        // Preserve the historical multi-rung diagnostic as the `message` —
        // worker/example-video.ts persists it into the row's `fetchError`,
        // where the yt-dlp text is the whole point.
        operatorMessage: `Could not fetch Instagram video metadata (${diagnostic})`,
      },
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
