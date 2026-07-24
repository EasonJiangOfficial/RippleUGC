/**
 * Fetch public TikTok profile videos.
 *
 * Sole strategy: RapidAPI TikTok Scraper (tiktok-api23) — reliable, paid,
 * never used SCRAPE_PROXY_URL.
 *
 * Three other strategies (yt-dlp, HTML profile-page scraping, TikTok's
 * internal web API) previously ran behind this one as fallbacks (tiktok-api23
 * was promoted to Strategy 1 in the 2026-07 proxy-402 fix), but all three
 * depended on the IPRoyal residential proxy to have any chance of getting
 * past TikTok's bot detection from a datacenter IP. IPRoyal is out of
 * credit and won't be topped up (owner decision), so those strategies were
 * removed along with the proxy helper (lib/scrape/proxy.ts). See the PR
 * that removed them for the full writeup.
 */
import axios from "axios";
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

/**
 * Scrape public videos from a TikTok profile.
 *
 * @param username - The TikTok username (without @)
 * @param limit - Max videos to return (default 30)
 * @param tier - PR-A item 9: tiktok-api23 daily-budget tier for the RapidAPI
 *   request. Defaults to "interactive" (the gate's own default) so existing
 *   user-triggered callers are unaffected. Cron/discovery callers MUST pass
 *   "bulk" explicitly — see lib/scrape/tiktok-api23-budget.ts.
 */
export async function scrapeTikTokInspiration(
  username: string,
  limit = 30,
  tier: TikTokApi23Tier = "interactive",
): Promise<InspirationVideoData[]> {
  const cleanUsername = username.replace(/^@/, "");

  // Junk-username guard: reject before spending ANY scrape attempt. Real
  // production PublicCreator rows occasionally end up with a display name
  // ("Ryan Vee") or a `ref:tiktok:<id>` placeholder in the username column
  // — neither can ever resolve to a real profile, so the scrape below would
  // always fail. Fail fast with a specific, actionable error instead of
  // burning doomed HTTP calls per creator.
  if (!isValidTikTokUsername(cleanUsername)) {
    console.warn(
      `[TikTok Inspiration] Rejecting @${cleanUsername} — ${INVALID_TIKTOK_USERNAME_ERROR}`,
    );
    throw new Error(INVALID_TIKTOK_USERNAME_ERROR);
  }

  console.log(`[TikTok Inspiration] Scraping @${cleanUsername}`);

  // Per-strategy outcome, collected for the final "all strategies failed"
  // error so operators get a compact breakdown (e.g. "api23: 0 videos")
  // instead of a generic message that gives no signal about WHY it failed.
  const attempts: string[] = [];

  // Sole strategy: RapidAPI tiktok-api23 (paid; never proxied — module doc).
  const rapidApiKey = process.env.RAPIDAPI_KEY;
  if (rapidApiKey) {
    try {
      // PR-A item 9 — gate BEFORE the request fires (mirrors looter2's
      // chokepoint pattern): a budget-exhausted tier logs a WARN and skips
      // the call (and its metering) instead of attempting it. There is no
      // further fallback strategy — a gate-block here surfaces the same
      // "couldn't fetch" state as any other RapidAPI failure below.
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
        attempts.push(`api23: ${summarizeStrategyError(msg)}`);
      }
    }
  } else {
    attempts.push("api23: skipped (no RAPIDAPI_KEY)");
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
 * tag for the combined scrapeError summary. tiktok-api23 (the sole
 * remaining strategy) never touched SCRAPE_PROXY_URL, so a 402 here is a
 * provider "payment required", never the old proxy-out-of-credit signature
 * the removed proxied strategies used to hit. Anything else is truncated
 * rather than dropped, so a genuinely new failure mode is still visible.
 */
function summarizeStrategyError(msg: string): string {
  if (/\b402\b/.test(msg)) return "HTTP 402 (payment required)";
  if (/\b407\b/.test(msg)) return "HTTP 407 (auth failed)";
  if (/\b429\b/.test(msg)) return "rate limited (429)";
  const oneLine = msg.replace(/\s+/g, " ").trim();
  return oneLine.length > 100 ? `${oneLine.slice(0, 97)}...` : oneLine;
}

/**
 * Use RapidAPI TikTok API (tiktok-api23) to fetch user posts.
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
 * Map a list of raw TikTok items to InspirationVideoData, dropping any item
 * that yields an empty platformVideoId (see `mapTikTokItem`). Centralizes the
 * map+null-filter so the RapidAPI strategy is guarded consistently.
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
