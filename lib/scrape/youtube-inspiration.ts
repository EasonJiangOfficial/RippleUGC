/**
 * YouTube Data API v3 source for the public-creator inspiration corpus.
 *
 * This is the branch `refreshPublicCreator` used to skip: there has never been
 * a YouTube data source in this repo (no RapidAPI provider exists for it —
 * only `instagram-looter2` and `tiktok-api23`), so 66 YouTube `PublicCreator`
 * rows had never been scraped once.
 *
 * ─── Auth: an API KEY, not OAuth ───────────────────────────────────────────
 *
 * `lib/sync/youtube-sync.ts` and `lib/posting/youtube-insights.ts` send
 * `Authorization: Bearer <access token>`, so they only ever work for a
 * creator's OWN connected channel. The inspiration corpus is PUBLIC creators
 * who connected nothing. Public channel/video reads need only
 * `?key=GOOGLE_API_KEY` — no OAuth, no consent, no token refresh.
 *
 * ⚠️ `GOOGLE_API_KEY` is SHARED. Its other consumer is
 * `app/api/videos/from-drive-folder/route.ts` (public Google Drive folder
 * scanning). If anyone ever adds API restrictions to that key in Google
 * Cloud, they must allow BOTH the Drive API and YouTube Data API v3, or one
 * of the two features breaks silently.
 *
 * ⚠️ It is NOT set on any Railway service as of 2026-09-02, so the worker
 * cannot run this path until an operator sets it there.
 *
 * ─── ⛔ search.list is banned, structurally ────────────────────────────────
 *
 * The daily grant is 10,000 quota units and endpoints are priced unevenly:
 * channels.list / playlistItems.list / videos.list cost 1 unit each, while
 * `search.list` costs 100. A search loop burns the entire day in 100 calls
 * and every creator refresh fails until midnight Pacific. So this module
 * never builds a search URL: {@link YT_UNIT_COST} is the complete, closed set
 * of endpoints it can address, `search` is not in it, and {@link ytGet}
 * refuses anything outside it at runtime as well as at compile time.
 *
 * ─── The 3-unit refresh ────────────────────────────────────────────────────
 *
 *   1. channels.list  part=snippet,statistics,contentDetails   1 unit
 *        → channel id, title, subscriberCount, uploads playlist id
 *   2. playlistItems.list  playlistId=<uploads>  maxResults=50 1 unit
 *        → the 50 most recent video ids
 *   3. videos.list  part=snippet,statistics  id=<≤50 ids>      1 unit
 *        → per-video title, thumbnails, publishedAt, view/like/comment counts
 *
 * 3 units per creator; a full 288-creator pass is ~864 units (<9% of a day).
 *
 * ─── Identity: the channel id IS the fix ───────────────────────────────────
 *
 * `PublicCreator.username` on YouTube holds the channel TITLE, not a handle —
 * the OAuth callback stores `snippet.title` (see
 * lib/inspiration/creator-identity.ts, which measured canonical "maria" worn
 * by 5 distinct channels and "jake" by 4). A title is not an identity, so
 * resolution here NEVER guesses:
 *
 *   1. `PublicCreator.ytChannelId` — the permanent `UC…` id, once we have it.
 *   2. The row's `sourcedFromConnectedAccountId` account's `platformUserId`
 *      (that FK names ONE account, so it cannot be ambiguous).
 *   3. Local `ConnectedAccount` rows on YOUTUBE whose username equals this
 *      row's, case-insensitively: EXACTLY ONE distinct `platformUserId` wins;
 *      TWO OR MORE is the "maria" case and SKIPS, writing nothing. Costs no
 *      quota at all — it is a DB read.
 *   4. `channels.list?forHandle=@<username>` — only when the username is
 *      handle-shaped, and only ACCEPTED when the returned channel's own
 *      `snippet.customUrl` or `snippet.title` folds to the same canonical
 *      string. Without that corroboration a one-word TITLE ("maria") would
 *      silently adopt whatever real @maria channel exists, which is precisely
 *      the corruption the skip rule exists to prevent.
 *
 * Whatever resolves, the `UC…` id is persisted to `PublicCreator.ytChannelId`
 * so every later refresh is identity-anchored instead of title-anchored. That
 * is the `platformUserId`-shaped column `lib/scrape/pfm-preferred.ts:49-52`
 * flagged as the correct fix.
 *
 * ─── Never write 0 over a real value ───────────────────────────────────────
 *
 * A channel may hide subscriber counts and a video may hide its statistics
 * (`statistics.viewCount` simply absent). Following
 * `lib/partner-analytics/metrics.ts#buildPartnerMetricsUpdate`: a hidden
 * value is carried forward from the stored row (one batched DB read), never
 * written as 0, and a hidden subscriber count leaves `followerCount` alone.
 */
import { prisma } from "@/lib/prisma";
import { canonicalCreatorUsername, isHandleShapedUsername } from "@/lib/inspiration/creator-identity";
import type { InspirationVideoData } from "./instagram-inspiration";
import {
  ensureYouTubeUnitBudget,
  burnRemainingYouTubeBudget,
  type YouTubeDataTier,
} from "./youtube-data-budget";
import { meterYouTubeApiUnits } from "@/lib/capacity/instrument";

const YT_API_BASE = "https://youtube.googleapis.com/youtube/v3";

/**
 * The COMPLETE set of endpoints this module may address, with each one's
 * quota cost. `search` (100 units) is deliberately absent — see the module
 * doc. Adding a key here is the one place a reviewer must look to catch a
 * quota regression.
 */
export const YT_UNIT_COST = {
  channels: 1,
  playlistItems: 1,
  videos: 1,
} as const;

export type YouTubeEndpoint = keyof typeof YT_UNIT_COST;

/** Max ids per videos.list call, and items per playlistItems page (both 50). */
const PAGE_SIZE = 50;

const HTTP_TIMEOUT_MS = 15_000;

/** Thrown when Google itself says the project's daily quota is gone. */
export class YouTubeQuotaExceededError extends Error {
  constructor() {
    super(
      "YouTube Data API returned 403 quotaExceeded — the project's daily " +
        "10,000-unit grant is spent until midnight US/Pacific.",
    );
    this.name = "YouTubeQuotaExceededError";
  }
}

/** Why a creator could not be refreshed (never an error — always a clean skip). */
export type YouTubeSkipReason =
  | "no-api-key"
  | "ambiguous-title"
  | "unresolvable-username"
  | "channel-not-found"
  | "no-uploads";

export interface YouTubeChannelSnapshot {
  channelId: string;
  title: string | null;
  /** null when the channel hides its subscriber count — never coerced to 0. */
  subscriberCount: number | null;
  uploadsPlaylistId: string | null;
  thumbnailUrl: string | null;
}

export interface YouTubeCreatorRefresh {
  videos: InspirationVideoData[];
  channel: YouTubeChannelSnapshot | null;
  skipped: YouTubeSkipReason | null;
  /** Quota units this refresh actually spent (0 on a DB-only skip). */
  unitsSpent: number;
}

/** The `PublicCreator` columns this source reads. */
export interface YouTubeRefreshCreator {
  id: string;
  username: string;
  ytChannelId?: string | null;
  sourcedFromConnectedAccountId?: string | null;
}

// ─── HTTP ───────────────────────────────────────────────────────────────────

interface YtThumbnails {
  default?: { url?: string };
  medium?: { url?: string };
  high?: { url?: string };
  standard?: { url?: string };
  maxres?: { url?: string };
}

interface YtChannelItem {
  id?: string;
  snippet?: { title?: string; customUrl?: string; thumbnails?: YtThumbnails };
  statistics?: { subscriberCount?: string; hiddenSubscriberCount?: boolean };
  contentDetails?: { relatedPlaylists?: { uploads?: string } };
}

interface YtPlaylistItem {
  contentDetails?: { videoId?: string; videoPublishedAt?: string };
}

interface YtVideoItem {
  id?: string;
  snippet?: {
    title?: string;
    description?: string;
    publishedAt?: string;
    thumbnails?: YtThumbnails;
  };
  statistics?: {
    viewCount?: string;
    likeCount?: string;
    commentCount?: string;
  };
}

/** Best available thumbnail, largest first. */
function bestThumbnail(t: YtThumbnails | undefined): string | null {
  return (
    t?.maxres?.url ??
    t?.standard?.url ??
    t?.high?.url ??
    t?.medium?.url ??
    t?.default?.url ??
    null
  );
}

/**
 * One budgeted, metered YouTube Data API GET.
 *
 * `endpoint` is typed to {@link YouTubeEndpoint} AND re-checked at runtime, so
 * `search` cannot be reached even from untyped/JS callers. The budget is
 * charged the endpoint's real unit cost BEFORE the request and metered after
 * it is issued (mirrors the RapidAPI gates: check, then meter).
 */
async function ytGet<T>(
  endpoint: YouTubeEndpoint,
  params: Record<string, string>,
  tier: YouTubeDataTier,
  apiKey: string,
): Promise<T> {
  const cost = YT_UNIT_COST[endpoint];
  if (!cost) {
    // Unreachable through the type system; a real guard for JS callers and
    // for anyone tempted to add "search" by string.
    throw new Error(
      `[youtube-inspiration] refusing to call YouTube endpoint "${endpoint}" — ` +
        `not in the allowed 1-unit set (${Object.keys(YT_UNIT_COST).join(", ")})`,
    );
  }

  await ensureYouTubeUnitBudget(tier, cost);

  const url = new URL(`${YT_API_BASE}/${endpoint}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set("key", apiKey);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
  meterYouTubeApiUnits(cost);

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    if (res.status === 403 && /quotaExceeded|dailyLimitExceeded/.test(body)) {
      // Google's counter is authoritative; stop paying to rediscover this.
      burnRemainingYouTubeBudget();
      throw new YouTubeQuotaExceededError();
    }
    // NOTE: the URL carries the API key, so it must never appear in an error.
    throw new Error(
      `YouTube Data API ${endpoint} failed: HTTP ${res.status} ${body.slice(0, 200)}`,
    );
  }

  return (await res.json()) as T;
}

// ─── Identity resolution ────────────────────────────────────────────────────

/**
 * Distinct YouTube channel ids known LOCALLY for this creator's stored title.
 * Zero quota. Two or more is the "maria" collision — the caller must skip.
 */
async function localChannelIdCandidates(
  creator: YouTubeRefreshCreator,
): Promise<string[]> {
  if (creator.sourcedFromConnectedAccountId) {
    const byFk = await prisma.connectedAccount.findFirst({
      where: { id: creator.sourcedFromConnectedAccountId, platform: "YOUTUBE" },
      select: { platformUserId: true },
    });
    // The FK names ONE account, so it is never ambiguous — return it alone.
    if (byFk?.platformUserId) return [byFk.platformUserId];
  }

  const byTitle = await prisma.connectedAccount.findMany({
    where: {
      platform: "YOUTUBE",
      username: { equals: creator.username, mode: "insensitive" },
    },
    select: { platformUserId: true },
  });
  return [...new Set(byTitle.map((a) => a.platformUserId).filter(Boolean))];
}

/**
 * True when `channel` corroborates that `username` really names it — its
 * handle (`customUrl`, e.g. "@mrbeast") or its title folds to the same
 * canonical string. Required before trusting a `forHandle` lookup, because a
 * one-word channel TITLE is indistinguishable from a handle by shape.
 */
export function channelCorroboratesUsername(
  username: string,
  channel: { customUrl?: string | null; title?: string | null },
): boolean {
  const want = canonicalCreatorUsername(username);
  if (!want) return false;
  const customUrl = channel.customUrl
    ? canonicalCreatorUsername(channel.customUrl)
    : null;
  const title = channel.title ? canonicalCreatorUsername(channel.title) : null;
  return customUrl === want || title === want;
}

function toChannelSnapshot(item: YtChannelItem): YouTubeChannelSnapshot | null {
  if (!item.id) return null;
  const hidden =
    item.statistics?.hiddenSubscriberCount === true ||
    item.statistics?.subscriberCount === undefined;
  const subs = hidden ? null : Number(item.statistics?.subscriberCount);
  return {
    channelId: item.id,
    title: item.snippet?.title ?? null,
    subscriberCount: Number.isFinite(subs as number) ? (subs as number) : null,
    uploadsPlaylistId: item.contentDetails?.relatedPlaylists?.uploads ?? null,
    thumbnailUrl: bestThumbnail(item.snippet?.thumbnails),
  };
}

const CHANNEL_PARTS = "snippet,statistics,contentDetails";

/**
 * Resolve this creator to exactly one real channel, or a skip reason. Costs at
 * most ONE unit (a single channels.list); the ambiguity check that prevents
 * mis-attribution is a DB read and costs nothing.
 */
export async function resolveChannel(
  creator: YouTubeRefreshCreator,
  tier: YouTubeDataTier,
  apiKey: string,
): Promise<
  | { channel: YouTubeChannelSnapshot; unitsSpent: number }
  | { skipped: YouTubeSkipReason; unitsSpent: number }
> {
  const candidates = creator.ytChannelId
    ? [creator.ytChannelId]
    : await localChannelIdCandidates(creator);

  if (!creator.ytChannelId && candidates.length > 1) {
    // The "maria" case: one title, several real channels. Attaching one
    // channel's videos to this row is silent corpus corruption — skip.
    console.warn(
      `[youtube-inspiration] "${creator.username}" matches ${candidates.length} ` +
        `distinct YouTube channels — skipping rather than guessing`,
    );
    return { skipped: "ambiguous-title", unitsSpent: 0 };
  }

  const channelId = creator.ytChannelId ?? candidates[0] ?? null;

  if (channelId) {
    const data = await ytGet<{ items?: YtChannelItem[] }>(
      "channels",
      { part: CHANNEL_PARTS, id: channelId },
      tier,
      apiKey,
    );
    const channel = toChannelSnapshot(data.items?.[0] ?? {});
    return channel
      ? { channel, unitsSpent: YT_UNIT_COST.channels }
      : { skipped: "channel-not-found", unitsSpent: YT_UNIT_COST.channels };
  }

  // No local identity at all. A handle-shaped username MAY be a real handle —
  // but only if the channel it returns corroborates the name (see doc).
  const canonical = canonicalCreatorUsername(creator.username);
  if (!canonical || !isHandleShapedUsername(canonical)) {
    return { skipped: "unresolvable-username", unitsSpent: 0 };
  }

  const data = await ytGet<{ items?: YtChannelItem[] }>(
    "channels",
    { part: CHANNEL_PARTS, forHandle: `@${canonical}` },
    tier,
    apiKey,
  );
  const items = data.items ?? [];
  if (items.length === 0) {
    return { skipped: "channel-not-found", unitsSpent: YT_UNIT_COST.channels };
  }
  if (items.length > 1) {
    return { skipped: "ambiguous-title", unitsSpent: YT_UNIT_COST.channels };
  }
  const channel = toChannelSnapshot(items[0]);
  if (
    !channel ||
    !channelCorroboratesUsername(creator.username, {
      customUrl: items[0].snippet?.customUrl ?? null,
      title: items[0].snippet?.title ?? null,
    })
  ) {
    return { skipped: "unresolvable-username", unitsSpent: YT_UNIT_COST.channels };
  }
  return { channel, unitsSpent: YT_UNIT_COST.channels };
}

// ─── Video fetch ────────────────────────────────────────────────────────────

/** Parse a YouTube count string; undefined/garbage → null (NEVER 0). */
function parseCount(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * Map videos.list items to corpus rows, carrying stored metrics forward for
 * any video whose statistics are hidden so a refresh can never write 0 over a
 * real measurement.
 */
function mapVideos(
  items: YtVideoItem[],
  stored: Map<string, { viewCount: number; likeCount: number; commentCount: number }>,
): InspirationVideoData[] {
  const out: InspirationVideoData[] = [];
  for (const item of items) {
    if (!item.id) continue;
    const prior = stored.get(item.id);
    const published = item.snippet?.publishedAt
      ? new Date(item.snippet.publishedAt)
      : null;
    out.push({
      platformVideoId: item.id,
      caption: item.snippet?.title ?? null,
      thumbnailUrl: bestThumbnail(item.snippet?.thumbnails),
      // The Data API never exposes a downloadable media file; enrichment for
      // YouTube is caption-only (same shape as TikTok).
      mediaUrl: null,
      postUrl: `https://www.youtube.com/watch?v=${item.id}`,
      viewCount: parseCount(item.statistics?.viewCount) ?? prior?.viewCount ?? 0,
      likeCount: parseCount(item.statistics?.likeCount) ?? prior?.likeCount ?? 0,
      commentCount:
        parseCount(item.statistics?.commentCount) ?? prior?.commentCount ?? 0,
      postedAt:
        published && !Number.isNaN(published.getTime()) ? published : new Date(),
    });
  }
  return out;
}

/**
 * Refresh ONE YouTube creator: resolve identity, read the uploads playlist,
 * hydrate stats. 3 quota units on the happy path (channels + playlistItems +
 * videos), fewer on a skip. A multi-page `scan` costs 1 more unit per extra
 * playlist page and 1 more per extra 50 hydrated videos.
 *
 * Never throws for a "this creator can't be refreshed" condition — those come
 * back as `skipped` with an empty `videos` array so the caller writes nothing.
 * Budget exhaustion and genuine transport errors DO throw, so the caller can
 * tell "nothing to do" apart from "we failed".
 */
export interface YouTubeCreatorScanOptions {
  /**
   * How many `playlistItems` pages (50 uploads each, 1 unit each) this scan
   * may walk. Default 1 — the historical behaviour, and what every
   * inspiration-corpus caller wants.
   */
  maxPages?: number;
  /**
   * Bound the scan by upload date. Uploads come back NEWEST-FIRST, so paging
   * stops after the first page whose LAST item was published before this
   * instant, and only videos at or after it are hydrated with `videos.list`.
   *
   * ⚠️ IT IS A PAGE-LEVEL STOP, NOT AN ITEM-LEVEL ONE, on purpose. A video
   * whose `videoPublishedAt` does not follow the playlist's order (a private
   * upload made public later is the real case) can sit out of sequence; a
   * per-item early stop would end the walk on it and lose the newer videos
   * behind it. Stopping only at a page boundary means the whole 50-item page
   * is still examined, and an item with NO date is kept rather than dropped.
   * The residual failure mode is "an out-of-order video published more than a
   * page back is not refreshed this run", never "a wrong row is minted".
   */
  publishedAfter?: Date;
}

export async function fetchYouTubeCreatorVideos(
  creator: YouTubeRefreshCreator,
  tier: YouTubeDataTier = "bulk",
  scan: YouTubeCreatorScanOptions = {},
): Promise<YouTubeCreatorRefresh> {
  const apiKey = process.env.GOOGLE_API_KEY;
  if (!apiKey) {
    console.warn(
      "[youtube-inspiration] GOOGLE_API_KEY is not configured — skipping YouTube refresh",
    );
    return { videos: [], channel: null, skipped: "no-api-key", unitsSpent: 0 };
  }

  const resolved = await resolveChannel(creator, tier, apiKey);
  if ("skipped" in resolved) {
    return {
      videos: [],
      channel: null,
      skipped: resolved.skipped,
      unitsSpent: resolved.unitsSpent,
    };
  }

  let unitsSpent = resolved.unitsSpent;
  const { channel } = resolved;

  if (!channel.uploadsPlaylistId) {
    return { videos: [], channel, skipped: "no-uploads", unitsSpent };
  }

  const maxPages = Math.max(1, scan.maxPages ?? 1);
  const cutoffMs = scan.publishedAfter?.getTime() ?? null;
  const videoIds: string[] = [];
  let pageToken: string | undefined;

  for (let page = 0; page < maxPages; page++) {
    const playlist = await ytGet<{
      items?: YtPlaylistItem[];
      nextPageToken?: string;
    }>(
      "playlistItems",
      {
        part: "contentDetails",
        playlistId: channel.uploadsPlaylistId,
        maxResults: String(PAGE_SIZE),
        ...(pageToken ? { pageToken } : {}),
      },
      tier,
      apiKey,
    );
    unitsSpent += YT_UNIT_COST.playlistItems;

    const items = playlist.items ?? [];
    for (const item of items) {
      const id = item.contentDetails?.videoId;
      if (!id) continue;
      if (cutoffMs !== null) {
        const at = item.contentDetails?.videoPublishedAt;
        const ms = at ? Date.parse(at) : Number.NaN;
        // An unparseable date is KEPT — hydrating one extra video costs
        // nothing, dropping a real one loses a refresh.
        if (Number.isFinite(ms) && ms < cutoffMs) continue;
      }
      videoIds.push(id);
    }

    // Page-level early stop: the last upload on this page is already past the
    // cutoff, so every later page is older still.
    if (cutoffMs !== null && items.length > 0) {
      const lastAt = items[items.length - 1].contentDetails?.videoPublishedAt;
      const lastMs = lastAt ? Date.parse(lastAt) : Number.NaN;
      if (Number.isFinite(lastMs) && lastMs < cutoffMs) break;
    }

    pageToken = playlist.nextPageToken;
    if (!pageToken) break;
  }

  if (videoIds.length === 0) {
    return { videos: [], channel, skipped: "no-uploads", unitsSpent };
  }

  // One batched read of what we already store, so hidden stats carry forward
  // instead of writing 0 (buildPartnerMetricsUpdate's rule).
  const existing = await prisma.publicCreatorVideo.findMany({
    where: { creatorId: creator.id, platformVideoId: { in: videoIds } },
    select: {
      platformVideoId: true,
      viewCount: true,
      likeCount: true,
      commentCount: true,
    },
  });
  const stored = new Map(
    existing.map((row) => [
      row.platformVideoId,
      {
        viewCount: row.viewCount,
        likeCount: row.likeCount,
        commentCount: row.commentCount,
      },
    ]),
  );

  // videos.list takes at most 50 ids per call (1 unit each), so a multi-page
  // scan hydrates in chunks rather than one oversized request.
  const detailItems: YtVideoItem[] = [];
  for (let i = 0; i < videoIds.length; i += PAGE_SIZE) {
    const detail = await ytGet<{ items?: YtVideoItem[] }>(
      "videos",
      {
        part: "snippet,statistics",
        id: videoIds.slice(i, i + PAGE_SIZE).join(","),
      },
      tier,
      apiKey,
    );
    unitsSpent += YT_UNIT_COST.videos;
    detailItems.push(...(detail.items ?? []));
  }

  return {
    videos: mapVideos(detailItems, stored),
    channel,
    skipped: null,
    unitsSpent,
  };
}

/**
 * The `PublicCreator` column updates a resolved channel implies. Fill-if-null
 * / never-blank semantics throughout: a hidden subscriber count writes
 * NOTHING rather than 0, and a title only fills an empty `displayName`.
 */
export function youtubeChannelCreatorFields(
  channel: YouTubeChannelSnapshot,
  current: { ytChannelId?: string | null; displayName?: string | null },
): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  if (current.ytChannelId !== channel.channelId) {
    data.ytChannelId = channel.channelId;
  }
  if (typeof channel.subscriberCount === "number" && channel.subscriberCount > 0) {
    data.followerCount = channel.subscriberCount;
  }
  if (!current.displayName && channel.title) data.displayName = channel.title;
  if (channel.thumbnailUrl) data.profilePicUrl = channel.thumbnailUrl;
  return data;
}

// ─── Entry-time identity resolution (adding a creator) ──────────────────────

/**
 * Resolve a typed-in YouTube handle to ONE real channel, at the moment someone
 * adds it. Costs 1 quota unit.
 *
 * WHY AT ENTRY: a YouTube `username` is a channel TITLE, so accepting a bare
 * string now and resolving it at scrape time re-creates the ambiguity this
 * whole feature exists to remove. Resolving here means every NEW row carries a
 * real `UC…` id from birth, even though older rows may not.
 *
 * Ambiguity is NEVER resolved by picking one — the caller must refuse and ask
 * the person to disambiguate. So is "no such channel": a row that can never
 * fill is worse than a clear error.
 *
 * Also the entry point the boosted-handle view-count puller should use, so
 * there stays exactly ONE YouTube client and ONE quota accountant in the repo.
 */
export type YouTubeHandleResolution =
  | { status: "ok"; channel: YouTubeChannelSnapshot }
  | { status: "not-found" }
  | { status: "ambiguous"; count: number }
  | { status: "unavailable"; reason: "no-api-key" };

export async function resolveYouTubeChannelByHandle(
  handle: string,
  tier: YouTubeDataTier = "interactive",
): Promise<YouTubeHandleResolution> {
  const apiKey = process.env.GOOGLE_API_KEY;
  if (!apiKey) return { status: "unavailable", reason: "no-api-key" };

  const canonical = canonicalCreatorUsername(handle);
  if (!canonical) return { status: "not-found" };

  const data = await ytGet<{ items?: YtChannelItem[] }>(
    "channels",
    { part: CHANNEL_PARTS, forHandle: `@${canonical}` },
    tier,
    apiKey,
  );
  const items = data.items ?? [];
  if (items.length === 0) return { status: "not-found" };
  if (items.length > 1) return { status: "ambiguous", count: items.length };

  const channel = toChannelSnapshot(items[0]);
  return channel ? { status: "ok", channel } : { status: "not-found" };
}
