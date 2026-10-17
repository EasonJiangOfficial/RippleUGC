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
 *
 * ## `mediaUrl` is deliberately NOT populated by the list-scrape mapper below
 *
 * Empirically verified 2026-07-25 (see `resolveTikTokPlayableUrl` further
 * down for the field that DOES work): `item.video.playAddr` /
 * `downloadAddr` / `PlayAddrStruct.UrlList` / every `bitrateInfo[].PlayAddr`
 * entry — everything this LIST endpoint (`/api/user/posts`) hands back for
 * free — live on `v16-webapp-prime.tiktok.com` and return HTTP 403 "Access
 * Denied" (Akamai edge ACL, `x-cache: TCP_DENIED`) when fetched directly,
 * from a residential US IP, across four different header/UA combinations
 * (plain, iPhone Safari, Android TikTok app UA, desktop Chrome+Range) and
 * confirmed independently via both axios and curl. This is an
 * infrastructure-level block, not a bot-UA check — the same trap
 * `lib/inspiration/tiktok-video-source.ts`'s module doc documents for
 * yt-dlp's own resolved URL. Assigning any of these fields to `mediaUrl`
 * here would just reproduce the exact 2,265-row poisoned-mediaUrl bug this
 * fix is cleaning up, with a different (still-broken) host.
 *
 * A genuinely fetchable URL exists — see `resolveTikTokPlayableUrl` — but it
 * requires a SEPARATE tiktok-api23 call PER VIDEO. Doing that from this
 * bulk list-scrape mapper would multiply RapidAPI spend roughly 15x on every
 * creator-feed sync (2 calls today vs. up to `limit` extra calls), which
 * this codebase's own established mirror philosophy explicitly rejects —
 * see lib/inspiration/video-mirror.ts's module doc: "mirror on first play,
 * never in bulk". So the resolve is called lazily, once per video, only on
 * first PLAY — see lib/inspiration/video-mirror.ts#mirrorTikTokVideoToStorage.
 */
import axios from "axios";
import {
  meterRapidApiRequest,
  captureRapidApiHeaders,
} from "@/lib/capacity/instrument";
import {
  captureDownloadQuotaHeaders,
  ensureTikTokDownloadBudget,
  meterTikTokDownloadRequest,
  TikTokDownloadBudgetExhaustedError,
  type TikTokDownloadTier,
} from "@/lib/scrape/tiktok-download-budget";
import {
  ensureTikTokApi23Budget,
  TikTokApi23BudgetExhaustedError,
  type TikTokApi23Tier,
} from "./tiktok-api23-budget";
import { isValidTikTokUsername, INVALID_TIKTOK_USERNAME_ERROR } from "./tiktok-username";
import { extractProviderDisplayName } from "@/lib/inspiration/creator-display-name";

/** Canonical RapidAPI host for the tiktok-api23 integration. */
const TIKTOK_API23_HOST = "tiktok-api23.p.rapidapi.com";

/**
 * NOTE: this is a SECOND, structurally-identical declaration of the interface
 * `lib/scrape/instagram-inspiration.ts` also exports under the same name.
 * Pre-existing duplication (consumers like `lib/popular-creator-sync.ts`
 * import the Instagram one and are handed TikTok values, which typecheck
 * structurally). Left as-is rather than unified in this PR — deduping it is a
 * cross-cutting refactor with its own blast radius — but the two MUST stay
 * field-for-field identical or that structural compatibility silently breaks.
 */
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
  /**
   * The video author's human-readable name when the FEED payload carried one
   * (TikTok `author.nickname`). See the twin declaration in
   * lib/scrape/instagram-inspiration.ts for the full rationale.
   */
  authorDisplayName?: string | null;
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

/** api23's per-page cap, and the page cap for one backfill scrape. */
const TIKTOK_PAGE_SIZE = 35;
const TIKTOK_MAX_PAGES = 4;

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

  // Step 2: Fetch posts using secUid. api23 caps one page at 35, so a
  // backfill (limit above that) follows `cursor` until `limit` or the end of
  // the profile. A later page that fails keeps the pages already fetched: the
  // creator stays under INSPIRATION_BACKFILL_TARGET, so its next scrape is a
  // backfill again and retries it.
  // A limit that fits one page (every routine scrape) never pages, even when
  // api23 hands back a short page, so routine cost stays one call.
  const maxPages = limit > TIKTOK_PAGE_SIZE ? TIKTOK_MAX_PAGES : 1;
  const items: any[] = [];
  let cursor = "0";
  for (let page = 0; page < maxPages && items.length < limit; page++) {
    let body: any;
    try {
      meterRapidApiRequest("rapidapi:tiktok-api23");
      const postsRes = await axios.get(
        "https://tiktok-api23.p.rapidapi.com/api/user/posts",
        {
          params: { secUid, count: Math.min(limit, TIKTOK_PAGE_SIZE), cursor },
          headers,
          timeout: 20_000,
        }
      );
      captureRapidApiHeaders(TIKTOK_API23_HOST, postsRes.headers);
      body = postsRes.data?.data;
    } catch (err) {
      if (page === 0) throw err;
      console.warn(
        `[TikTok Inspiration] page ${page + 1} failed for @${username}, keeping ` +
          `${items.length} video(s): ${err instanceof Error ? err.message : String(err)}`,
      );
      break;
    }
    const pageItems: any[] = body?.itemList ?? [];
    items.push(...pageItems);
    const next = body?.cursor;
    if (pageItems.length === 0 || !body?.hasMore || next == null || String(next) === cursor) break;
    cursor = String(next);
  }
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
export function mapTikTokItem(item: any, username: string): InspirationVideoData | null {
  const videoId = String(item.id ?? item.video?.id ?? "");
  if (!videoId) return null;
  const stats = item.stats ?? item.statsV2 ?? {};

  return {
    platformVideoId: videoId,
    caption: item.desc ?? item.video_description ?? item.title ?? null,
    // `author.nickname` is TikTok's display name — the SAME field
    // lib/scrape/public-creator-profile-sync.ts reads from the (separately
    // billed) `/api/user/info` PROFILE endpoint, except it is already sitting
    // in this LIST payload beside the `author.uniqueId` this module has always
    // read. Capturing it costs zero extra requests and is what lets the daily
    // sync fill `PublicCreator.displayName` — see
    // lib/inspiration/creator-display-name.ts for the precedence rules and
    // PR #1119, which flagged this exact plumbing as a deferred free win.
    // Guarded by the shared `extractProviderDisplayName`, so a nickname that
    // merely echoes the handle is correctly treated as "no name".
    authorDisplayName: extractProviderDisplayName(
      item.author?.nickname,
      username,
    ),
    thumbnailUrl:
      item.video?.cover ??
      item.video?.dynamicCover ??
      item.video?.originCover ??
      item.cover_image_url ??
      null,
    // Deliberately NOT `item.video.playAddr`/`downloadAddr` — see this
    // module's doc comment above for the empirical proof those hosts are
    // Akamai-edge-blocked without a proxy. A real playable url is resolved
    // LAZILY on first play instead (resolveTikTokPlayableUrl below).
    mediaUrl: null,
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
 * Fetch ONE post's metadata (caption/thumbnail/stats/postedAt) by
 * `platformVideoId`, via tiktok-api23's `/api/post/detail` endpoint —
 * `lib/scrape/fetch-single-video.ts`'s TikTok branch uses this so a pasted
 * TikTok URL never needs yt-dlp (see that module's doc comment for why:
 * yt-dlp is a proxy-dependent path, and 2026-07-25's owner ruling removed
 * every TikTok route into it).
 *
 * Verified 2026-07-25: `itemInfo.itemStruct` in this endpoint's response is
 * byte-shape-identical to one `/api/user/posts` list item (same `.video`,
 * `.author.uniqueId`, `.desc`, `.createTime`, `.stats`/`.statsV2` fields) —
 * so it's mapped through the EXACT SAME {@link mapTikTokItem} the list
 * scrape uses, rather than duplicating field-fallback logic that could drift.
 *
 * Gated behind the SAME tiktok-api23 daily budget `scrapeTikTokInspiration`
 * uses. `tier` defaults to "interactive" (a pasted link is user-triggered);
 * bulk/cron callers (e.g. the metric-refresh worker) MUST pass "bulk".
 *
 * Never throws: any failure (missing key, budget exhausted, network error,
 * malformed response, no matching item) resolves to `null` so the caller can
 * fall back to oEmbed.
 */
export async function fetchTikTokPostDetailViaRapidApi(
  platformVideoId: string,
  apiKey: string,
  tier: TikTokApi23Tier = "interactive",
): Promise<InspirationVideoData | null> {
  const item = await fetchTikTokItemStruct(platformVideoId, apiKey, tier);
  if (!item) return null;
  const username = item.author?.uniqueId ?? "unknown";
  return mapTikTokItem(item, username);
}

/**
 * The raw `itemInfo.itemStruct` from `/api/post/detail`, budget-gated exactly
 * as before — {@link fetchTikTokPostDetailViaRapidApi} is now a thin mapper
 * over this. Split out because the transcript path needs a field the
 * {@link InspirationVideoData} mapping deliberately drops
 * (`video.subtitleInfos` — see {@link fetchTikTokCaptionTrackUrl}), and
 * duplicating the axios call would let the two budget gates drift apart.
 *
 * Never throws: every failure resolves to `null`.
 */
async function fetchTikTokItemStruct(
  platformVideoId: string,
  apiKey: string,
  tier: TikTokApi23Tier,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any | null> {
  try {
    await ensureTikTokApi23Budget(tier);
  } catch (err) {
    if (err instanceof TikTokApi23BudgetExhaustedError) {
      console.warn(`[TikTok Inspiration] fetchTikTokPostDetailViaRapidApi skipped — ${err.message}`);
    } else {
      console.warn(
        `[TikTok Inspiration] fetchTikTokPostDetailViaRapidApi budget check failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    return null;
  }

  try {
    meterRapidApiRequest("rapidapi:tiktok-api23");
    const res = await axios.get("https://tiktok-api23.p.rapidapi.com/api/post/detail", {
      params: { videoId: platformVideoId },
      headers: {
        "X-RapidAPI-Key": apiKey,
        "X-RapidAPI-Host": TIKTOK_API23_HOST,
      },
      timeout: 15_000,
    });
    captureRapidApiHeaders(TIKTOK_API23_HOST, res.headers);

    const item = res.data?.itemInfo?.itemStruct;
    if (!item) {
      console.warn(
        `[TikTok Inspiration] fetchTikTokPostDetailViaRapidApi: no itemStruct for videoId=${platformVideoId}`,
      );
      return null;
    }
    return item;
  } catch (err) {
    console.warn(
      `[TikTok Inspiration] fetchTikTokPostDetailViaRapidApi failed for videoId=${platformVideoId}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return null;
  }
}

/**
 * One entry of TikTok's `video.subtitleInfos` — an ALREADY-TRANSCRIBED caption
 * track TikTok produced with its own ASR and serves as public WebVTT.
 *
 * Verified against live `/api/post/detail` responses on 2026-09-03: 5 of 10
 * sampled library videos carried exactly one entry, shaped
 * `{ Url, UrlExpire, Size, LanguageID, LanguageCodeName: "eng-US",
 *    Format: "webvtt", Version: "1:big_caption", Source: "ASR" }`.
 * The other 5 had `subtitleInfos: []` (`claInfo.noCaptionReason = 3`) — so
 * "absent" is the common case and MUST fall through to the download rungs,
 * never fail.
 *
 * The `Url` is an unauthenticated tiktokcdn GET (verified with curl, same
 * date) — no proxy, no special headers, ~300 ms — which is why this rung can
 * run on Vercel as well as on the worker.
 */
export interface TikTokCaptionTrack {
  readonly url: string;
  /** e.g. "eng-US". */
  readonly languageCodeName: string;
  /** "webvtt" in every observed response. */
  readonly format: string;
}

/**
 * The caption track for a TikTok video, or null when it has none (the ~50%
 * case) or anything at all goes wrong.
 *
 * Costs ONE plan-wide tiktok-api23 call and — deliberately — zero calls
 * against the scarce `/api/download/*` quota. That is the whole point: a hit
 * here replaces a download-quota call AND a Groq call with a ~2 KB text fetch.
 */
export async function fetchTikTokCaptionTrackUrl(
  platformVideoId: string,
  apiKey: string,
  tier: TikTokApi23Tier = "interactive",
): Promise<TikTokCaptionTrack | null> {
  const item = await fetchTikTokItemStruct(platformVideoId, apiKey, tier);
  const infos = item?.video?.subtitleInfos;
  if (!Array.isArray(infos) || infos.length === 0) return null;

  const usable = infos.filter(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (i: any) => typeof i?.Url === "string" && i.Url.length > 0,
  );
  if (usable.length === 0) return null;
  // Prefer an English track when several exist; otherwise take the first.
  // Language is informational — the transcript is whatever TikTok's own ASR
  // heard, in the video's own language, exactly like Whisper's output.
  const picked =
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    usable.find((i: any) => String(i.LanguageCodeName ?? "").startsWith("eng")) ??
    usable[0];

  return {
    url: String(picked.Url),
    languageCodeName: String(picked.LanguageCodeName ?? "unknown"),
    format: String(picked.Format ?? "webvtt"),
  };
}

/** A directly-fetchable (no proxy) TikTok video URL, resolved close to play time. */
export interface ResolvedTikTokPlayableUrl {
  readonly url: string;
  readonly contentType: string;
}

/**
 * Resolve ONE post's directly-fetchable video URL via tiktok-api23's
 * `/api/download/video` endpoint — the RapidAPI-hosted "download" endpoint,
 * distinct from the `/api/user/posts` LIST endpoint `scrapeFromRapidApi`
 * above uses.
 *
 * ## Why this endpoint, and not `item.video.playAddr`
 *
 * See this module's top-of-file doc comment for the full empirical writeup.
 * Short version: `playAddr`/`downloadAddr`/`bitrateInfo[].PlayAddr` (free,
 * already in the list-scrape payload) are Akamai-edge-blocked without a
 * proxy. This SEPARATE endpoint returns `{ play, play_watermark }` on a
 * DIFFERENT CDN host (`v16m.tiktokcdn-us.com`, already on
 * `THUMBNAIL_HOST_ALLOWLIST` — see lib/inspiration/thumbnail-proxy.ts) that
 * IS fetchable with zero special headers (verified with axios AND curl, 200
 * `video/mp4`, real `ftyp` magic bytes, from a residential US IP).
 *
 * `play` is used, NEVER `play_watermark`. Confirmed by URL-path comparison
 * against the SAME item's list-scrape payload: `play`'s path matches
 * `item.video.playAddr` exactly (byte-identical size too), and
 * `play_watermark`'s matches `item.video.downloadAddr` — TikTok's watermarked
 * "save to device" rendition, which this codebase never wants (no watermark
 * requirement, matches the thumbnail/mirror conventions elsewhere).
 *
 * ## h264 vs h265
 *
 * `play` mirrors `playAddr`'s rendition, which is TikTok's single
 * non-adaptive delivery — sampled 30/30 real production videos across 2
 * creators on 2026-07-25 and every one reported `item.video.codecType ===
 * "h264"`. h265/`bytevc1` renditions only ever appeared in the *adaptive*
 * `bitrateInfo[]` manifest, which this endpoint does not expose — matching
 * `lib/inspiration/tiktok-video-source.ts`'s "Why h264 is forced" section
 * (yt-dlp's OWN adaptive-manifest selector has to actively filter h265 back
 * OUT; the single-file playAddr/downloadAddr rendition never carries it in
 * the first place). No separate codec check is done here on that basis.
 *
 * ## Cost
 *
 * One extra tiktok-api23 call PER RESOLVE, gated behind the SAME daily
 * budget `scrapeTikTokInspiration` uses (default tier: "interactive" — this
 * is a user-triggered play, not a bulk job). Never called from the list
 * scrape above — see this module's top-of-file doc comment.
 *
 * Never throws: any failure (missing key, budget exhausted, network error,
 * malformed response) resolves to `null` so the caller can report an honest
 * failure. There is no fallback engine — an owner ruling 2026-07-25 removed
 * the yt-dlp last resort that used to sit behind this for TikTok; RapidAPI is
 * now the ONLY strategy.
 */
export async function resolveTikTokPlayableUrl(
  postUrl: string,
  apiKey: string,
  tier: TikTokApi23Tier = "interactive",
  /**
   * Which DOWNLOAD-endpoint tier this resolve spends against — a quota that
   * is entirely separate from `tier`'s plan-wide daily budget (500 per
   * rolling window vs ~6,000/day; see lib/scrape/tiktok-download-budget.ts).
   *
   * Defaults to interactive for a plan tier of "interactive" and bulk
   * otherwise, which preserves every existing caller's behaviour. The
   * transcript path passes "bulk" EXPLICITLY while keeping its plan tier
   * "interactive": a pasted-link transcript still has a user waiting on the
   * cheap plan-wide quota, but it must never be the thing that consumes the
   * last of the scarce download quota and leaves a video unplayable.
   */
  downloadTier: TikTokDownloadTier = tier === "interactive" ? "interactive" : "bulk",
): Promise<ResolvedTikTokPlayableUrl | null> {
  try {
    await ensureTikTokApi23Budget(tier);
  } catch (err) {
    if (err instanceof TikTokApi23BudgetExhaustedError) {
      console.warn(`[TikTok Inspiration] resolveTikTokPlayableUrl skipped — ${err.message}`);
      return null;
    }
    console.warn(
      `[TikTok Inspiration] resolveTikTokPlayableUrl budget check failed: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return null;
  }

  // SECOND gate: the /api/download/* endpoints carry their own small quota
  // (500 per rolling window) that the plan-wide budget above cannot see. See
  // lib/scrape/tiktok-download-budget.ts for the header evidence. Failure to
  // pass resolves to null exactly like the plan-wide gate does — the caller
  // reports an honest failure, nothing throws out of here.
  try {
    await ensureTikTokDownloadBudget(downloadTier);
  } catch (err) {
    if (err instanceof TikTokDownloadBudgetExhaustedError) {
      console.warn(`[TikTok Inspiration] resolveTikTokPlayableUrl skipped — ${err.message}`);
      return null;
    }
    console.warn(
      `[TikTok Inspiration] resolveTikTokPlayableUrl download-quota check failed: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return null;
  }

  try {
    meterRapidApiRequest("rapidapi:tiktok-api23");
    meterTikTokDownloadRequest();
    const res = await axios.get("https://tiktok-api23.p.rapidapi.com/api/download/video", {
      params: { url: postUrl },
      headers: {
        "X-RapidAPI-Key": apiKey,
        "X-RapidAPI-Host": TIKTOK_API23_HOST,
      },
      timeout: 15_000,
    });
    captureRapidApiHeaders(TIKTOK_API23_HOST, res.headers);
    // Prefer the provider's own remaining count over our local tally on the
    // NEXT check. Awaited (not voided) so a burst of resolves cannot all read
    // the same stale snapshot; the write is a single Redis SET.
    await captureDownloadQuotaHeaders(res.headers);

    const play = res.data?.play;
    if (typeof play !== "string" || !play) {
      console.warn(
        `[TikTok Inspiration] resolveTikTokPlayableUrl: no usable "play" field for ${postUrl}`,
      );
      return null;
    }
    return { url: play, contentType: "video/mp4" };
  } catch (err) {
    console.warn(
      `[TikTok Inspiration] resolveTikTokPlayableUrl failed for ${postUrl}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return null;
  }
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
