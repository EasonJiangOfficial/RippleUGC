/**
 * Fetch public TikTok profile videos.
 *
 * Strategy 1 (preferred): RapidAPI tiktok-api23 — reliable, paid, does NOT
 *   use SCRAPE_PROXY_URL (see scrapeFromRapidApi — no getProxyConfig call).
 * Strategy 2 (fallback):  yt-dlp — free, no API key, rich metadata, but
 *   PROXIED (--proxy from SCRAPE_PROXY_URL).
 * Strategy 3 (fallback):  HTML scraping with embedded JSON parsing. PROXIED.
 * Strategy 4 (fallback):  TikTok internal web API. PROXIED.
 *
 * Strategy 1 is promoted ahead of the 3 proxied strategies (2026-07):
 * SCRAPE_PROXY_URL (IPRoyal) is out of credit and every proxied call 402s,
 * while tiktok-api23 is unaffected. Trying it first means a per-creator
 * scrape succeeds on attempt 1 instead of burning a guaranteed-402 call
 * before reaching the strategy that actually works. The 3 proxied
 * strategies are NOT removed — they stay as fallbacks in their original
 * relative order (yt-dlp → profile-page → web-API) so they resume working
 * automatically the moment the proxy is refunded/replaced. Do not change
 * their internal `getProxyConfig()` usage.
 */
import axios from "axios";
import { execFile } from "child_process";
import { getProxyConfig } from "./proxy";
import {
  meterRapidApiRequest,
  captureRapidApiHeaders,
} from "@/lib/capacity/instrument";
import {
  ensureTikTokApi23Budget,
  TikTokApi23BudgetExhaustedError,
  type TikTokApi23Tier,
} from "./tiktok-api23-budget";
import { isValidTikTokUsername, INVALID_TIKTOK_USERNAME_ERROR } from "./tiktok-username";

/** Canonical RapidAPI host for the tiktok-api23 integration. */
const TIKTOK_API23_HOST = "tiktok-api23.p.rapidapi.com";

/** First configured proxy URL (if any) — used by yt-dlp's --proxy flag. */
function getYtDlpProxyArg(): string[] {
  const single = process.env.SCRAPE_PROXY_URL?.trim();
  const multi = process.env.SCRAPE_PROXY_URLS?.trim();
  const proxy = single || multi?.split(",")[0]?.trim();
  return proxy ? ["--proxy", proxy] : [];
}

export interface InspirationVideoData {
  platformVideoId: string;
  caption: string | null;
  thumbnailUrl: string | null;
  mediaUrl?: string | null;
  postUrl: string;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: Date;
}

/** Browser-like headers to avoid bot detection (fallback strategies) */
const BROWSER_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  "Accept-Encoding": "gzip, deflate, br",
  "Cache-Control": "no-cache",
  Pragma: "no-cache",
  "Sec-Ch-Ua": '"Chromium";v="125", "Not.A/Brand";v="24"',
  "Sec-Ch-Ua-Mobile": "?0",
  "Sec-Ch-Ua-Platform": '"macOS"',
  "Sec-Fetch-Dest": "document",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Site": "none",
  "Sec-Fetch-User": "?1",
  "Upgrade-Insecure-Requests": "1",
  Cookie: `tt_webid=1; tt_webid_v2=1; ttwid=1`,
};

/**
 * Scrape public videos from a TikTok profile.
 *
 * @param username - The TikTok username (without @)
 * @param limit - Max videos to return (default 30)
 * @param tier - PR-A item 9: tiktok-api23 daily-budget tier for the RapidAPI
 *   strategy (Strategy 1 — see the module doc for the 2026-07 reorder).
 *   Defaults to "interactive" (the gate's own default) so existing
 *   user-triggered callers are unaffected. Cron/discovery callers MUST pass
 *   "bulk" explicitly — see lib/scrape/tiktok-api23-budget.ts. No-op for the
 *   other 3 strategies (yt-dlp / profile-page / web API never call
 *   tiktok-api23).
 */
export async function scrapeTikTokInspiration(
  username: string,
  limit = 30,
  tier: TikTokApi23Tier = "interactive",
): Promise<InspirationVideoData[]> {
  const cleanUsername = username.replace(/^@/, "");

  // Junk-username guard: reject before spending ANY strategy attempt. Real
  // production PublicCreator rows occasionally end up with a display name
  // ("Ryan Vee") or a `ref:tiktok:<id>` placeholder in the username column
  // — neither can ever resolve to a real profile, so every strategy below
  // would fail identically. Fail fast with a specific, actionable error
  // instead of burning 1-4 doomed HTTP/exec calls per creator.
  if (!isValidTikTokUsername(cleanUsername)) {
    console.warn(
      `[TikTok Inspiration] Rejecting @${cleanUsername} — ${INVALID_TIKTOK_USERNAME_ERROR}`,
    );
    throw new Error(INVALID_TIKTOK_USERNAME_ERROR);
  }

  console.log(`[TikTok Inspiration] Scraping @${cleanUsername}`);

  // Per-strategy outcome, collected for the final "all strategies failed"
  // error so operators get a compact breakdown (e.g. "api23: 0 videos;
  // ytdlp: proxy 402; profile: proxy 402; webapi: proxy 402") instead of a
  // generic message that gives no signal about WHICH strategies failed WHY.
  const attempts: string[] = [];

  // Strategy 1: RapidAPI tiktok-api23 (paid; NOT proxied — see module doc).
  const rapidApiKey = process.env.RAPIDAPI_KEY;
  if (rapidApiKey) {
    try {
      // PR-A item 9 — gate BEFORE the request fires (mirrors looter2's
      // chokepoint pattern): a budget-exhausted tier logs a WARN and skips
      // straight to the next strategy instead of attempting (and metering)
      // the call. This is a "skip this strategy", not "abort the whole
      // scrape" — scrapeTikTokInspiration's contract is a graceful
      // multi-strategy fallback chain, so gate-block degrades exactly like
      // any other strategy failure already does.
      await ensureTikTokApi23Budget(tier);
      const videos = await scrapeFromRapidApi(cleanUsername, rapidApiKey, limit);
      if (videos.length > 0) return videos;
      attempts.push("api23: 0 videos");
    } catch (err: unknown) {
      if (err instanceof TikTokApi23BudgetExhaustedError) {
        console.warn(
          `[TikTok Inspiration] RapidAPI skipped — ${err.message}`,
        );
        attempts.push("api23: budget exhausted");
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[TikTok Inspiration] RapidAPI scrape failed: ${msg}`);
        attempts.push(`api23: ${summarizeStrategyError(msg, false)}`);
      }
    }
  } else {
    attempts.push("api23: skipped (no RAPIDAPI_KEY)");
  }

  // Strategy 2 (fallback): yt-dlp (free, no API key; proxied)
  try {
    const videos = await scrapeViaYtDlp(cleanUsername, limit);
    if (videos.length > 0) return videos;
    attempts.push("ytdlp: 0 videos");
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[TikTok Inspiration] yt-dlp failed: ${msg}`);
    attempts.push(`ytdlp: ${summarizeStrategyError(msg, true)}`);
  }

  // Strategy 3 (fallback): Parse embedded JSON from profile page HTML (proxied)
  try {
    const videos = await scrapeFromProfilePage(cleanUsername, limit);
    if (videos.length > 0) return videos;
    attempts.push("profile: 0 videos");
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[TikTok Inspiration] Profile page scrape failed: ${msg}`);
    attempts.push(`profile: ${summarizeStrategyError(msg, true)}`);
  }

  // Strategy 4 (fallback): Try the TikTok web API endpoint directly (proxied)
  try {
    const videos = await scrapeFromWebApi(cleanUsername, limit);
    if (videos.length > 0) return videos;
    attempts.push("webapi: 0 videos");
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[TikTok Inspiration] Web API scrape failed: ${msg}`);
    attempts.push(`webapi: ${summarizeStrategyError(msg, true)}`);
  }

  const summary = attempts.join("; ");
  console.log(`[TikTok Inspiration] All strategies failed for @${cleanUsername}: ${summary}`);
  // Keep the "Could not scrape @<user>." / "All strategies failed" phrasing
  // intact — lib/inspiration/backfill-mediaurls.ts's isPermanentScrapeError
  // pattern-matches on exactly those two substrings to classify this as a
  // permanent (vs. transient) failure. The summary is appended, not
  // substituted, so that classifier keeps working unchanged.
  throw new Error(
    `Could not scrape @${cleanUsername}. All strategies failed: ${summary}`
  );
}

/**
 * Compact a raw strategy error message down to a short, operator-scannable
 * tag for the combined scrapeError summary. `proxied` picks the correct
 * attribution for a 402/407 — Strategy 1 (api23) never touches
 * SCRAPE_PROXY_URL, so a 402 there is NOT the proxy-out-of-credit signature
 * the 3 fallback strategies hit; mislabeling it "proxy" would send an
 * operator chasing the wrong system. Anything else is truncated rather than
 * dropped, so a genuinely new failure mode is still visible.
 */
function summarizeStrategyError(msg: string, proxied: boolean): string {
  if (/\b402\b/.test(msg)) {
    return proxied
      ? "proxy 402 (SCRAPE_PROXY_URL out of credit)"
      : "HTTP 402 (payment required)";
  }
  if (/\b407\b/.test(msg)) {
    return proxied ? "proxy 407 (auth failed)" : "HTTP 407 (auth failed)";
  }
  if (/\b429\b/.test(msg)) return "rate limited (429)";
  const oneLine = msg.replace(/\s+/g, " ").trim();
  return oneLine.length > 100 ? `${oneLine.slice(0, 97)}...` : oneLine;
}

/**
 * Strategy 2 (fallback): Use yt-dlp to fetch user videos (free, no API key,
 * but proxied — see module doc).
 */
async function scrapeViaYtDlp(
  username: string,
  limit: number
): Promise<InspirationVideoData[]> {
  console.log(`[TikTok Inspiration] Trying yt-dlp for @${username}`);

  return new Promise((resolve, reject) => {
    execFile(
      "yt-dlp",
      [
        "--flat-playlist",
        "--dump-json",
        "--playlist-items", `1:${limit}`,
        "--no-warnings",
        ...getYtDlpProxyArg(),
        `https://www.tiktok.com/@${username}`,
      ],
      { maxBuffer: 50 * 1024 * 1024, timeout: 60_000 },
      (err, stdout, stderr) => {
        if (err) {
          return reject(new Error(`yt-dlp error: ${err.message}`));
        }

        const lines = stdout.trim().split("\n").filter(Boolean);
        if (lines.length === 0) {
          return resolve([]);
        }

        const videos: InspirationVideoData[] = [];
        for (const line of lines) {
          try {
            const item = JSON.parse(line);
            // Skip rows with no usable platformVideoId — an empty id collides
            // on the unique (creatorId, platformVideoId) DB constraint as an
            // empty string, collapsing every empty-id item into one garbage
            // row. Mirrors the IG mapper guard (instagram-inspiration.ts:747).
            const platformVideoId = String(item.id ?? "");
            if (!platformVideoId) continue;
            videos.push({
              platformVideoId,
              caption: item.title ?? item.description ?? null,
              thumbnailUrl: item.thumbnails?.[0]?.url ?? null,
              mediaUrl: item.url ?? null,
              postUrl: item.webpage_url ?? item.url ?? `https://www.tiktok.com/@${username}/video/${platformVideoId}`,
              viewCount: Number(item.view_count ?? 0),
              likeCount: Number(item.like_count ?? 0),
              commentCount: Number(item.comment_count ?? 0),
              postedAt: item.timestamp
                ? new Date(item.timestamp * 1000)
                : new Date(),
            });
          } catch {
            // skip unparseable lines
          }
        }

        console.log(`[TikTok Inspiration] yt-dlp returned ${videos.length} videos for @${username}`);
        resolve(videos);
      }
    );
  });
}

/**
 * Strategy 1 (preferred): Use RapidAPI TikTok API (tiktok-api23) to fetch
 * user posts — NOT proxied (see module doc). Two-step: resolve
 * username → secUid, then fetch posts.
 */
async function scrapeFromRapidApi(
  username: string,
  apiKey: string,
  limit: number
): Promise<InspirationVideoData[]> {
  console.log(`[TikTok Inspiration] Trying RapidAPI (tiktok-api23) for @${username}`);

  const headers = {
    "X-RapidAPI-Key": apiKey,
    "X-RapidAPI-Host": "tiktok-api23.p.rapidapi.com",
  };

  // Step 1: Resolve username to secUid
  meterRapidApiRequest("rapidapi:tiktok-api23");
  const infoRes = await axios.get(
    "https://tiktok-api23.p.rapidapi.com/api/user/info",
    {
      params: { uniqueId: username },
      headers,
      timeout: 15_000,
    }
  );
  captureRapidApiHeaders(TIKTOK_API23_HOST, infoRes.headers);

  const secUid: string | undefined =
    infoRes.data?.userInfo?.user?.secUid;
  if (!secUid) {
    throw new Error(`Could not resolve secUid for @${username}`);
  }

  // Step 2: Fetch posts using secUid
  meterRapidApiRequest("rapidapi:tiktok-api23");
  const postsRes = await axios.get(
    "https://tiktok-api23.p.rapidapi.com/api/user/posts",
    {
      params: {
        secUid,
        count: Math.min(limit, 35),
        cursor: "0",
      },
      headers,
      timeout: 20_000,
    }
  );
  captureRapidApiHeaders(TIKTOK_API23_HOST, postsRes.headers);

  const items: any[] = postsRes.data?.data?.itemList ?? [];
  if (items.length === 0) {
    console.warn(`[TikTok Inspiration] RapidAPI returned 0 videos for @${username}`);
    return [];
  }

  console.log(
    `[TikTok Inspiration] RapidAPI returned ${items.length} videos for @${username}`
  );

  return mapTikTokItems(items.slice(0, limit), username);
}

/**
 * Strategy 3 (fallback): Fetch profile page and parse embedded
 * __UNIVERSAL_DATA_FOR_REHYDRATION__. Proxied — see module doc.
 */
async function scrapeFromProfilePage(
  username: string,
  limit: number
): Promise<InspirationVideoData[]> {
  const url = `https://www.tiktok.com/@${username}`;

  const res = await axios.get(url, {
    headers: BROWSER_HEADERS,
    timeout: 20_000,
    maxRedirects: 5,
    ...getProxyConfig(),
  });

  const html: string = res.data;

  // Try parsing __UNIVERSAL_DATA_FOR_REHYDRATION__ (newer format)
  const universalMatch = html.match(
    /<script\s+id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/
  );
  if (universalMatch?.[1]) {
    try {
      const data = JSON.parse(universalMatch[1]);
      const userDetail =
        data?.["__DEFAULT_SCOPE__"]?.["webapp.user-detail"];
      const itemList: any[] = userDetail?.itemList ?? [];

      if (itemList.length > 0) {
        console.log(
          `[TikTok Inspiration] Found ${itemList.length} videos from UNIVERSAL_DATA`
        );
        return mapTikTokItems(itemList.slice(0, limit), username);
      }
    } catch (parseErr) {
      console.warn("[TikTok Inspiration] Failed to parse UNIVERSAL_DATA JSON");
    }
  }

  // Try SIGI_STATE (older format, some regions still use it)
  const sigiMatch = html.match(
    /<script\s+id="SIGI_STATE"[^>]*>([\s\S]*?)<\/script>/
  );
  if (sigiMatch?.[1]) {
    try {
      const data = JSON.parse(sigiMatch[1]);
      const itemModule = data?.ItemModule ?? {};
      const items = Object.values(itemModule) as any[];

      if (items.length > 0) {
        console.log(
          `[TikTok Inspiration] Found ${items.length} videos from SIGI_STATE`
        );
        return mapTikTokItems(items.slice(0, limit), username);
      }
    } catch (parseErr) {
      console.warn("[TikTok Inspiration] Failed to parse SIGI_STATE JSON");
    }
  }

  // Try the generic JSON-LD or next-data patterns
  const nextDataMatch = html.match(
    /<script\s+id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/
  );
  if (nextDataMatch?.[1]) {
    try {
      const data = JSON.parse(nextDataMatch[1]);
      const items: any[] =
        data?.props?.pageProps?.items ??
        data?.props?.pageProps?.itemList ??
        [];
      if (items.length > 0) {
        console.log(
          `[TikTok Inspiration] Found ${items.length} videos from NEXT_DATA`
        );
        return mapTikTokItems(items.slice(0, limit), username);
      }
    } catch (parseErr) {
      console.warn("[TikTok Inspiration] Failed to parse NEXT_DATA JSON");
    }
  }

  // Log diagnostic info for debugging
  const hasCaptcha = html.includes("captcha") || html.includes("verify") || html.includes("tiktok-verify-page");
  const hasLoginWall = html.includes("login-modal") || html.includes("LoginModal");
  const titleMatch = html.match(/<title>(.*?)<\/title>/);
  console.warn(
    `[TikTok Inspiration] Profile page scrape found no data for @${username}. ` +
    `Page title: "${titleMatch?.[1] ?? "unknown"}", ` +
    `captcha detected: ${hasCaptcha}, login wall: ${hasLoginWall}, ` +
    `HTML length: ${html.length}`
  );

  return [];
}

/**
 * Strategy 4 (fallback): Use TikTok's internal web API to fetch user posts.
 * Proxied — see module doc.
 */
async function scrapeFromWebApi(
  username: string,
  limit: number
): Promise<InspirationVideoData[]> {
  // First, get the user's secUid from the profile page or API
  const profileUrl = `https://www.tiktok.com/@${username}`;
  const profileRes = await axios.get(profileUrl, {
    headers: BROWSER_HEADERS,
    timeout: 15_000,
    ...getProxyConfig(),
  });

  const html: string = profileRes.data;

  // Extract secUid from the page data
  let secUid: string | null = null;

  const universalMatch = html.match(
    /<script\s+id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/
  );
  if (universalMatch?.[1]) {
    try {
      const data = JSON.parse(universalMatch[1]);
      secUid =
        data?.["__DEFAULT_SCOPE__"]?.["webapp.user-detail"]?.userInfo?.user
          ?.secUid ?? null;
    } catch {
      // ignore parse error
    }
  }

  if (!secUid) {
    // Try extracting secUid from other patterns in the HTML
    const secUidMatch = html.match(/"secUid"\s*:\s*"([^"]+)"/);
    secUid = secUidMatch?.[1] ?? null;
  }

  if (!secUid) {
    throw new Error("Could not extract secUid for user");
  }

  // Fetch posts via the web API
  const apiUrl = `https://www.tiktok.com/api/post/item_list/`;
  const apiRes = await axios.get(apiUrl, {
    params: {
      WebIdLastTime: Math.floor(Date.now() / 1000),
      aid: "1988",
      count: Math.min(limit, 35),
      secUid,
      cursor: "0",
    },
    headers: {
      ...BROWSER_HEADERS,
      Referer: `https://www.tiktok.com/@${username}`,
    },
    timeout: 15_000,
    ...getProxyConfig(),
  });

  const items: any[] = apiRes.data?.itemList ?? [];
  console.log(
    `[TikTok Inspiration] Web API returned ${items.length} videos`
  );

  return mapTikTokItems(items.slice(0, limit), username);
}

/**
 * Map a list of raw TikTok items to InspirationVideoData, dropping any item
 * that yields an empty platformVideoId (see `mapTikTokItem`). Centralizes the
 * map+null-filter so every strategy (RapidAPI, profile page, web API) is
 * guarded identically.
 */
function mapTikTokItems(items: any[], username: string): InspirationVideoData[] {
  const mapped: InspirationVideoData[] = [];
  for (const item of items) {
    const video = mapTikTokItem(item, username);
    if (video) mapped.push(video);
  }
  return mapped;
}

/**
 * Map a raw TikTok item (from any source) to InspirationVideoData.
 *
 * Returns `null` when the item has no usable id — an empty platformVideoId
 * collides on the unique (creatorId, platformVideoId) DB constraint as an
 * empty string, collapsing every empty-id item into one garbage row. Callers
 * filter the nulls out (mirrors the IG mapper guard at
 * instagram-inspiration.ts:747). Filtering here at the source keeps empty-id
 * items from ever entering the array regardless of which strategy produced it.
 */
function mapTikTokItem(item: any, username: string): InspirationVideoData | null {
  const videoId = String(item.id ?? item.video?.id ?? "");
  if (!videoId) return null;
  const stats = item.stats ?? item.statsV2 ?? {};

  return {
    platformVideoId: videoId,
    caption: item.desc ?? item.video_description ?? item.title ?? null,
    thumbnailUrl:
      item.video?.cover ??
      item.video?.dynamicCover ??
      item.video?.originCover ??
      item.cover_image_url ??
      null,
    postUrl:
      item.share_url ??
      `https://www.tiktok.com/@${username}/video/${videoId}`,
    viewCount: Number(stats.playCount ?? stats.play_count ?? item.view_count ?? 0),
    likeCount: Number(stats.diggCount ?? stats.digg_count ?? item.like_count ?? 0),
    commentCount: Number(
      stats.commentCount ?? stats.comment_count ?? item.comment_count ?? 0
    ),
    postedAt: new Date(
      (Number(item.createTime ?? item.create_time ?? 0)) * 1000 ||
        Date.now()
    ),
  };
}

/**
 * Fetch video info from TikTok via oEmbed API (works for any public video URL).
 * Returns limited data (no view/like counts), but doesn't require auth.
 */
export async function fetchTikTokOEmbed(
  videoUrl: string
): Promise<{ title: string; thumbnailUrl: string; authorName: string } | null> {
  try {
    const res = await axios.get("https://www.tiktok.com/oembed", {
      params: { url: videoUrl },
      timeout: 10_000,
    });
    return {
      title: res.data?.title ?? "",
      thumbnailUrl: res.data?.thumbnail_url ?? "",
      authorName: res.data?.author_name ?? "",
    };
  } catch {
    return null;
  }
}
