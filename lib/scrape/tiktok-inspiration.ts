/**
 * Fetch public TikTok profile videos.
 *
 * Strategy 1 (preferred): yt-dlp — free, no API key, rich metadata.
 * Strategy 2 (fallback):  RapidAPI TikTok Scraper — reliable, paid.
 * Strategy 3 (fallback):  HTML scraping with embedded JSON parsing.
 * Strategy 4 (fallback):  TikTok internal web API.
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
 *   fallback strategy (Strategy 2 below). Defaults to "interactive" (the
 *   gate's own default) so existing user-triggered callers are unaffected.
 *   Cron/discovery callers MUST pass "bulk" explicitly — see
 *   lib/scrape/tiktok-api23-budget.ts. No-op for the other 3 strategies
 *   (yt-dlp / profile-page / web API never call tiktok-api23).
 */
export async function scrapeTikTokInspiration(
  username: string,
  limit = 30,
  tier: TikTokApi23Tier = "interactive",
): Promise<InspirationVideoData[]> {
  const cleanUsername = username.replace(/^@/, "");
  console.log(`[TikTok Inspiration] Scraping @${cleanUsername}`);

  // Strategy 1: yt-dlp (free, no API key)
  try {
    const videos = await scrapeViaYtDlp(cleanUsername, limit);
    if (videos.length > 0) return videos;
  } catch (err: unknown) {
    console.warn(`[TikTok Inspiration] yt-dlp failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  // Strategy 2: RapidAPI TikTok Scraper (paid fallback)
  const rapidApiKey = process.env.RAPIDAPI_KEY;
  if (rapidApiKey) {
    try {
      // PR-A item 9 — gate BEFORE the request fires (mirrors looter2's
      // chokepoint pattern): a budget-exhausted tier logs a WARN and skips
      // straight to Strategy 3/4 instead of attempting (and metering) the
      // call. This is a "skip this strategy", not "abort the whole scrape"
      // — scrapeTikTokInspiration's contract is a graceful multi-strategy
      // fallback chain, so gate-block degrades exactly like any other
      // Strategy-2 failure already does.
      await ensureTikTokApi23Budget(tier);
      const videos = await scrapeFromRapidApi(cleanUsername, rapidApiKey, limit);
      if (videos.length > 0) return videos;
    } catch (err: unknown) {
      if (err instanceof TikTokApi23BudgetExhaustedError) {
        console.warn(
          `[TikTok Inspiration] RapidAPI skipped — ${err.message}`,
        );
      } else {
        console.warn(
          `[TikTok Inspiration] RapidAPI scrape failed: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  }

  // Strategy 3: Parse embedded JSON from profile page HTML
  try {
    const videos = await scrapeFromProfilePage(cleanUsername, limit);
    if (videos.length > 0) return videos;
  } catch (err: unknown) {
    console.warn(
      `[TikTok Inspiration] Profile page scrape failed: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  // Strategy 4: Try the TikTok web API endpoint directly
  try {
    const videos = await scrapeFromWebApi(cleanUsername, limit);
    if (videos.length > 0) return videos;
  } catch (err: unknown) {
    console.warn(
      `[TikTok Inspiration] Web API scrape failed: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  console.log(`[TikTok Inspiration] All strategies failed for @${cleanUsername}`);
  throw new Error(
    `Could not scrape @${cleanUsername}. All strategies failed.`
  );
}

/**
 * Strategy 1: Use yt-dlp to fetch user videos (free, no API key).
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
 * Strategy 2: Use RapidAPI TikTok API (tiktok-api23) to fetch user posts.
 * Two-step: resolve username → secUid, then fetch posts.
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
 * Strategy 1: Fetch profile page and parse embedded __UNIVERSAL_DATA_FOR_REHYDRATION__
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
 * Strategy 2: Use TikTok's internal web API to fetch user posts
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
