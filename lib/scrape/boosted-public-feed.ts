/** Public feeds by handle: tracking-only PUBLIC_HANDLE accounts (and the retired
 * admin-attached PARTNER accounts). No OAuth, posts or messages.
 * Every request uses the existing provider budget; each worker pass also bounds
 * requests. Continuation is explicit and malformed 2xx never completes history. */
import { getPublisher } from "@/lib/redis-pubsub";
import {
  captureRapidApiHeaders,
  meterRapidApiRequest,
  meterYouTubeApiUnits,
} from "@/lib/capacity/instrument";
import { meterUsage } from "@/lib/usage/meter";
import { looter2RequestHeaders, LOOTER2_HOST } from "./looter2";
import { ensureTikTokApi23Budget } from "./tiktok-api23-budget";
import {
  ensureYouTubeUnitBudget,
  burnRemainingYouTubeBudget,
} from "./youtube-data-budget";
import { parseJsonPreservingBigIntegers } from "./lossless-json";
import type { FacebookPublicPost } from "./facebook-scraper3";

export type BoostedFeedPlatform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
export interface BoostedFeedPostPage {
  posts: FacebookPublicPost[];
  cursor: string | null;
}
export interface BoostedFeedScraper {
  platform: BoostedFeedPlatform;
  resolve(handle: string): Promise<string>;
  posts(
    identity: string,
    cursor: string | null,
    startDate?: string,
    postedSince?: Date,
  ): Promise<BoostedFeedPostPage>;
}
export class BoostedFeedScraperError extends Error {
  constructor(
    readonly kind: "config" | "rate-limit" | "transient" | "payload" | "budget",
    readonly retryAfterMs = 60_000,
    /** What actually failed, for the log line only: `http-402`, `TimeoutError`,
     * `SyntaxError`... Never a URL, header or body. A "transient" failure used to
     * carry nothing, so a handle stuck for days showed only "provider". */
    readonly detail?: string,
  ) {
    super(`Boosted feed ${kind}${detail ? ` (${detail})` : ""}`);
  }
}
type Obj = Record<string, any>;
function object(value: unknown): Obj {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new BoostedFeedScraperError("payload");
  return value as Obj;
}
function id(value: unknown): string {
  if (typeof value === "string" && value.trim()) return value;
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0)
    return String(value);
  throw new BoostedFeedScraperError("payload");
}
function count(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n =
    typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return typeof n === "number" &&
    Number.isSafeInteger(n) &&
    n >= 0 &&
    n <= 2147483647
    ? n
    : null;
}
function date(value: unknown, seconds = true): Date {
  const at = seconds ? new Date(Number(value) * 1000) : new Date(String(value));
  if (!Number.isFinite(at.getTime()) || at.getTime() <= 0)
    throw new BoostedFeedScraperError("payload");
  return at;
}
function continuation(more: unknown, cursor: unknown): string | null {
  if (more !== true && more !== false && more !== 1 && more !== 0)
    throw new BoostedFeedScraperError("payload");
  if (!more) return null;
  return id(cursor);
}
function unique(posts: FacebookPublicPost[]): FacebookPublicPost[] {
  const found = new Map<string, FacebookPublicPost>();
  for (const post of posts) {
    const previous = found.get(post.id);
    if (previous)
      for (const key of ["views", "likes", "comments", "shares"] as const)
        post[key] =
          previous[key] == null
            ? post[key]
            : post[key] == null
              ? previous[key]
              : Math.max(previous[key]!, post[key]!);
    found.set(post.id, post);
  }
  return [...found.values()];
}
const SHORTCODE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/**
 * The media id, exactly. Looter2 usually sends a 64-bit `pk` as a string, but
 * sometimes as a JSON number: 4022532961619944000 is above 2^53, `id()` refused
 * it, and the WHOLE page failed as "payload" (@meer.builds Instagram, reels page
 * 2, retried for days, 2026-11-10). The shortcode encodes the same id in base 64
 * (measured: 47 of 47 string ids on four live pages decode identically), so a
 * number we cannot trust is recovered from the code instead.
 */
function instagramMediaId(m: Obj, code: string): string {
  const raw = m.pk ?? m.id;
  if (typeof raw === "string" && /^\d+(_\d+)?$/.test(raw.trim())) return raw.trim().split("_")[0];
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0) return String(raw);
  const base = BigInt(64);
  let n = BigInt(0);
  for (const ch of code.slice(0, 11)) {
    const digit = SHORTCODE_ALPHABET.indexOf(ch);
    if (digit < 0) throw new BoostedFeedScraperError("payload");
    n = n * base + BigInt(digit);
  }
  if (n <= BigInt(0)) throw new BoostedFeedScraperError("payload");
  return n.toString();
}

export function parseBoostedInstagramPage(
  raw: unknown,
  actor: string,
  stage: "feed" | "reels",
): BoostedFeedPostPage {
  const outer = object(raw),
    body = object(outer.body ?? outer);
  if (outer.status === false || body.error || !Array.isArray(body.items))
    throw new BoostedFeedScraperError("payload");
  const posts = body.items.map((item: unknown): FacebookPublicPost => {
    const wrapper = object(item),
      m = object(wrapper.media ?? wrapper.node ?? wrapper);
    const author = object(m.user ?? m.owner);
    if (
      id(author.pk ?? author.id) !== actor &&
      !(
        Array.isArray(m.coauthor_producers) &&
        m.coauthor_producers.some(
          (coauthor: Obj) => id(coauthor.pk ?? coauthor.id) === actor,
        )
      )
    )
      throw new BoostedFeedScraperError("payload");
    const code = id(m.code ?? m.shortcode);
    if (!/^[A-Za-z0-9_-]+$/.test(code))
      throw new BoostedFeedScraperError("payload");
    const mediaType =
      m.media_type === 2 || m.product_type === "clips" || m.video_versions
        ? "VIDEO"
        : m.media_type === 8
          ? "CAROUSEL"
          : "IMAGE";
    return {
      id: code,
      sourceId: instagramMediaId(m, code),
      url: `https://www.instagram.com/${mediaType === "VIDEO" ? "reel" : "p"}/${code}/`,
      postedAt: date(m.taken_at ?? m.taken_at_timestamp),
      caption:
        typeof m.caption === "string" ? m.caption : (m.caption?.text ?? null),
      thumbnail:
        m.image_versions2?.candidates?.[0]?.url ?? m.display_url ?? null,
      mediaType,
      views: count(m.play_count ?? m.video_play_count ?? m.view_count),
      likes: count(m.like_count),
      comments: count(m.comment_count),
      shares: count(m.share_count),
    };
  });
  const paging = stage === "reels" ? object(body.paging_info) : body;
  const next = continuation(
    paging.more_available,
    stage === "reels" ? paging.max_id : paging.next_max_id,
  );
  // Visit both feeds: reels may be missing from the normal profile grid.
  return {
    posts: unique(posts),
    cursor: next
      ? JSON.stringify({ stage, next })
      : stage === "feed"
        ? JSON.stringify({ stage: "reels", next: null })
        : null,
  };
}
export function parseBoostedTikTokPage(
  raw: unknown,
  actor: string,
): BoostedFeedPostPage {
  const body = object(object(raw).data);
  const codes = [body.statusCode, body.status_code];
  if (codes.some((code) => code != null && code !== 0 && code !== "0"))
    throw new BoostedFeedScraperError("payload");
  // An account with no public posts answers statusCode 0 with no itemList and
  // no hasMore. That is a finished, empty history, not a bad payload.
  if (
    body.itemList === undefined &&
    body.hasMore === undefined &&
    codes.some((code) => code === 0 || code === "0")
  )
    return { posts: [], cursor: null };
  if (!Array.isArray(body.itemList))
    throw new BoostedFeedScraperError("payload");
  const posts = body.itemList.map((item: unknown): FacebookPublicPost => {
    const m = object(item),
      author = object(m.author),
      stats = object(m.stats ?? m.statistics);
    if (id(author.secUid) !== actor)
      throw new BoostedFeedScraperError("payload");
    const postId = id(m.id);
    const username = id(author.uniqueId);
    if (!/^[A-Za-z0-9._]+$/.test(username) || !/^\d+$/.test(postId))
      throw new BoostedFeedScraperError("payload");
    return {
      id: postId,
      sourceId: postId,
      url: `https://www.tiktok.com/@${username}/${m.imagePost ? "photo" : "video"}/${postId}`,
      postedAt: date(m.createTime),
      caption: typeof m.desc === "string" ? m.desc : null,
      thumbnail:
        m.video?.cover ??
        m.imagePost?.images?.[0]?.imageURL?.urlList?.[0] ??
        null,
      mediaType: m.imagePost ? "CAROUSEL" : "VIDEO",
      views: count(stats.playCount),
      likes: count(stats.diggCount),
      comments: count(stats.commentCount),
      shares: count(stats.shareCount),
    };
  });
  return {
    posts: unique(posts),
    cursor: continuation(body.hasMore, body.cursor),
  };
}
function retryDelay(value: string | null): number {
  if (!value) return 60_000;
  const ms = /^\d+$/.test(value)
    ? Number(value) * 1000
    : Date.parse(value) - Date.now();
  return Number.isFinite(ms) ? Math.max(1000, ms) : 60_000;
}
async function redisBounded<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new BoostedFeedScraperError("transient")),
          2000,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
export function createBoostedFeedScraper(
  platform: BoostedFeedPlatform,
  options: {
    fetch?: typeof fetch;
    maxRequests?: number;
    signal?: AbortSignal;
    /** Usage-meter attribution. Tracking-only accounts pass their own key. */
    attributionKey?: string;
  } = {},
): BoostedFeedScraper {
  let requests = 0;
  const host =
    platform === "INSTAGRAM"
      ? LOOTER2_HOST
      : platform === "TIKTOK"
        ? "tiktok-api23.p.rapidapi.com"
        : "www.googleapis.com";
  const provider =
    platform === "INSTAGRAM"
      ? "rapidapi:instagram-looter2"
      : platform === "TIKTOK"
        ? "rapidapi:tiktok-api23"
        : "youtube-data-api";
  const request = async (
    path: string,
    params: Record<string, string>,
  ): Promise<Obj> => {
    options.signal?.throwIfAborted();
    if (requests >= Math.min(options.maxRequests ?? 60, 60))
      throw new BoostedFeedScraperError("budget");
    const key =
      platform === "YOUTUBE"
        ? process.env.GOOGLE_API_KEY
        : process.env.RAPIDAPI_KEY;
    if (!key) throw new BoostedFeedScraperError("config", 6 * 60 * 60_000);
    const redis = getPublisher(),
      cooldownKey = `scrape:boosted:${host}:cooldown`;
    const wait =
      Number(await redisBounded(redis.get(cooldownKey))) - Date.now();
    if (wait > 0) throw new BoostedFeedScraperError("rate-limit", wait);
    let headers: Record<string, string> = {};
    try {
      if (platform === "INSTAGRAM")
        headers = await looter2RequestHeaders("bulk");
      else if (platform === "TIKTOK") {
        await ensureTikTokApi23Budget("bulk");
        headers = { "X-RapidAPI-Key": key, "X-RapidAPI-Host": host };
        meterRapidApiRequest(provider);
      } else await ensureYouTubeUnitBudget("bulk", 1);
    } catch {
      throw new BoostedFeedScraperError("budget", 15 * 60_000);
    }
    requests++;
    const url = new URL(`https://${host}${path}`);
    Object.entries(params).forEach(([name, value]) =>
      url.searchParams.set(name, value),
    );
    if (platform === "YOUTUBE") url.searchParams.set("key", key);
    const occurredAt = new Date();
    options.signal?.throwIfAborted();
    try {
      if (platform === "YOUTUBE") meterYouTubeApiUnits(1);
      const response = await (options.fetch ?? fetch)(url, {
        headers,
        signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
        redirect: "error",
      });
      if (platform !== "YOUTUBE")
        captureRapidApiHeaders(host, response.headers);
      if (response.status === 429) {
        const delay = retryDelay(response.headers.get("retry-after"));
        await redisBounded(
          redis.set(
            cooldownKey,
            String(Date.now() + delay),
            "PX",
            Math.ceil(delay),
          ),
        );
        throw new BoostedFeedScraperError("rate-limit", delay);
      }
      const text = await response.text();
      if (
        platform === "YOUTUBE" &&
        response.status === 403 &&
        /quotaExceeded|dailyLimitExceeded/.test(text)
      ) {
        burnRemainingYouTubeBudget();
        throw new BoostedFeedScraperError("budget", 60 * 60_000);
      }
      // A channel with no public uploads has no uploads playlist: YouTube
      // answers 404 playlistNotFound. That is an empty history, not an outage.
      if (
        platform === "YOUTUBE" &&
        response.status === 404 &&
        path === "/youtube/v3/playlistItems" &&
        /playlistNotFound/.test(text)
      )
        return { items: [] };
      if (!response.ok)
        throw new BoostedFeedScraperError(
          response.status === 401 || response.status === 403
            ? "config"
            : "transient",
          60_000,
          `http-${response.status}`,
        );
      return object(parseJsonPreservingBigIntegers(text));
    } catch (error) {
      if (error instanceof BoostedFeedScraperError) throw error;
      throw new BoostedFeedScraperError(
        "transient",
        60_000,
        error instanceof Error ? error.name.slice(0, 40) : "unknown",
      );
    } finally {
      if (platform !== "YOUTUBE")
        await meterUsage({
          attributionKey: options.attributionKey ?? "system:boosted-feed",
          occurredAt,
          provider,
          operation: "scrape",
          unit: "call",
          quantity: 1,
        });
    }
  };
  return {
    platform,
    async resolve(handle) {
      const clean = handle.replace(/^@/, "");
      if (!/^[A-Za-z0-9._-]+$/.test(clean))
        throw new BoostedFeedScraperError("payload");
      if (platform === "INSTAGRAM") {
        const outer = await request("/id", { username: clean }),
          body = object(outer.body ?? outer);
        if (
          body.status === false ||
          String(body.username).toLowerCase() !== clean.toLowerCase()
        )
          throw new BoostedFeedScraperError("payload");
        return id(body.user_id);
      }
      if (platform === "TIKTOK") {
        const body = await request("/api/user/info", { uniqueId: clean }),
          user = object(body.userInfo?.user);
        if (String(user.uniqueId).toLowerCase() !== clean.toLowerCase())
          throw new BoostedFeedScraperError("payload");
        return id(user.secUid);
      }
      const body = await request("/youtube/v3/channels", {
        part: "contentDetails",
        forHandle: `@${clean}`,
      });
      if (!Array.isArray(body.items) || body.items.length !== 1)
        throw new BoostedFeedScraperError("payload");
      return JSON.stringify({
        actor: id(body.items[0].id),
        playlist: id(body.items[0].contentDetails?.relatedPlaylists?.uploads),
      });
    },
    async posts(identity, cursor, startDate, postedSince) {
      if (platform === "INSTAGRAM") {
        // The recent scan has a small page budget. Interleave the grid and
        // Reels so a long grid can't crowd out videos posted only to Reels.
        const recent = postedSince
          ? (cursor ? object(JSON.parse(cursor)) : { stage: "feed", feed: null, reels: null })
          : null;
        const position = recent
          ? { stage: recent.stage, next: recent[recent.stage] }
          : cursor ? object(JSON.parse(cursor)) : { stage: "feed", next: null };
        if (
          !["feed", "reels"].includes(position.stage) ||
          !(position.next === null || typeof position.next === "string")
        )
          throw new BoostedFeedScraperError("payload");
        const body = await request(
          position.stage === "feed" ? "/user-feeds" : "/reels",
          {
            id: identity,
            count: "50",
            ...(position.next ? { max_id: position.next } : {}),
          },
        );
        const page = parseBoostedInstagramPage(body, identity, position.stage);
        if (!recent) return page;
        const next = page.cursor ? object(JSON.parse(page.cursor)) : null;
        const other = position.stage === "feed" ? "reels" : "feed";
        recent[position.stage] = next && next.stage === position.stage ? next.next : false;
        if (recent[other] !== false) recent.stage = other;
        return {
          ...page,
          cursor: recent.feed === false && recent.reels === false ? null : JSON.stringify(recent),
        };
      }
      if (platform === "TIKTOK")
        return parseBoostedTikTokPage(
          await request("/api/user/posts", {
            secUid: identity,
            count: "35",
            cursor: cursor ?? "0",
          }),
          identity,
        );
      const source = object(JSON.parse(identity));
      const listing = await request("/youtube/v3/playlistItems", {
        part: "contentDetails",
        playlistId: id(source.playlist),
        maxResults: "50",
        ...(cursor ? { pageToken: cursor } : {}),
      });
      if (
        !Array.isArray(listing.items) ||
        !(
          listing.nextPageToken === undefined ||
          typeof listing.nextPageToken === "string"
        )
      )
        throw new BoostedFeedScraperError("payload");
      const ids = listing.items
        .filter((item: Obj) => {
          if (!postedSince) return true;
          const publishedAt = Date.parse(item.contentDetails?.videoPublishedAt ?? "");
          return !Number.isFinite(publishedAt) || publishedAt >= postedSince.getTime();
        })
        .map((item: Obj) => id(item.contentDetails?.videoId));
      const body = ids.length
        ? await request("/youtube/v3/videos", {
            part: "snippet,statistics",
            id: ids.join(","),
          })
        : { items: [] };
      if (!Array.isArray(body.items))
        throw new BoostedFeedScraperError("payload");
      const posts = body.items.map((m: Obj): FacebookPublicPost => {
        if (
          !ids.includes(id(m.id)) ||
          id(m.snippet?.channelId) !== source.actor
        )
          throw new BoostedFeedScraperError("payload");
        const t = m.snippet.thumbnails;
        return {
          id: m.id,
          sourceId: m.id,
          url: `https://www.youtube.com/watch?v=${encodeURIComponent(m.id)}`,
          postedAt: date(m.snippet.publishedAt, false),
          // The title, then the description: `??` kept an empty description and
          // threw the title away, so every public-feed YouTube caption was "" and
          // caption matching could never place a Short (measured 2026-11-07).
          caption: m.snippet.title?.trim() || m.snippet.description?.trim() || null,
          thumbnail: t?.maxres?.url ?? t?.high?.url ?? t?.medium?.url ?? null,
          mediaType: "VIDEO",
          views: count(m.statistics?.viewCount),
          likes: count(m.statistics?.likeCount),
          comments: count(m.statistics?.commentCount),
          shares: null,
        };
      });
      // Preserve the existing YouTube newest-first, page-boundary refresh rule.
      const last = listing.items.at(-1)?.contentDetails?.videoPublishedAt;
      const pastWindow =
        startDate &&
        last &&
        Number.isFinite(Date.parse(last)) &&
        Date.parse(last) < Date.parse(startDate);
      return {
        posts: unique(posts),
        cursor: pastWindow ? null : listing.nextPageToken || null,
      };
    },
  };
}
