/**
 * Pure mapping + URL logic for ingesting INSTAGRAM and TIKTOK post metrics from
 * Apify actors — the provider-independent replacement for per-post metrics.
 *
 * WHY THIS EXISTS: publishing is moving off Post for Me to Outstand, and
 * Outstand's per-post metrics do NOT cover the whole library.
 *
 * ⚠ AMENDED 2026-08-19: the original wording here was "Outstand returns NO
 * per-post metrics". That is false — `GET /v1/posts/{id}/analytics` exists and
 * lib/providers/outstand.ts `syncPosts` now reads it. This path is still
 * REQUIRED, for a narrower but permanent reason: Outstand's `GET /posts` lists
 * only posts CREATED THROUGH OUTSTAND, so its analytics can never reach a
 * creator's existing back catalogue or anything published by another provider.
 * Outstand analytics covers posts Ripple published through Outstand; this
 * covers everything else. They are complements, not substitutes.
 *
 * The direct platform syncs
 * (lib/sync/instagram-sync.ts, tiktok-sync.ts) cannot fill the gap either —
 * under Outstand we store a placeholder credential (`outstand:<id>`), not a
 * real platform access token, so a Graph/TikTok API call 401s. Apify scrapes
 * the public profile and needs no platform token at all, so this path works
 * for a post no matter which provider published it (PFM, Outstand, direct).
 *
 * NO DB, NO worker, NO Next.js imports — imported by BOTH the Railway worker
 * (worker/social-metrics-refresh.ts) and its unit tests, so it stays
 * side-effect-free.
 *
 * ACTOR CHOICES (ids verified live against api.apify.com on 2026-08-19; output
 * field names taken from each actor's own published output sample):
 *   INSTAGRAM → apify/instagram-scraper (shu8hvrXbJbY3Eb9W). Apify's own
 *     first-party IG actor, the most-used one on the platform, and the only
 *     one whose items carry BOTH the numeric media `id` (which is exactly what
 *     PlatformPost.platformPostId holds for IG) and the `shortCode` (which is
 *     what permalinkUrl holds) — so it can be matched in either id-space.
 *   TIKTOK → clockworks/tiktok-scraper (GdWCkxBtKWOsKjdch). The de-facto
 *     standard TikTok actor; its `id` is the video id we already store, and
 *     `playCount` is the same quantity the direct TikTok sync writes as
 *     `viewCount` (research API `view_count`).
 * Both accept a PROFILE and return the N most-recent posts, which is the same
 * shape the proven Facebook path uses.
 */

import {
  clean,
  firstPositiveCount,
  toCount,
  type MappedPostMetrics,
} from "./metrics-update";

export const APIFY_INSTAGRAM_ACTOR_ID = "shu8hvrXbJbY3Eb9W";
export const APIFY_TIKTOK_ACTOR_ID = "GdWCkxBtKWOsKjdch";

/** Input subset we send to apify/instagram-scraper. */
export interface ApifyInstagramInput {
  /** Profile urls (https://www.instagram.com/<handle>/). */
  directUrls: string[];
  resultsType: "posts";
  resultsLimit?: number;
  onlyPostsNewerThan?: string;
  addParentData?: boolean;
}

/** Input subset we send to clockworks/tiktok-scraper. */
export interface ApifyTikTokInput {
  /** Bare handles, no leading `@`. */
  profiles: string[];
  resultsPerPage?: number;
  profileScrapeSections?: string[];
  profileSorting?: string;
  excludePinnedPosts?: boolean;
  oldestPostDateUnified?: string;
  shouldDownloadVideos?: boolean;
  shouldDownloadCovers?: boolean;
  shouldDownloadAvatars?: boolean;
  shouldDownloadSlideshowImages?: boolean;
  shouldDownloadMusicCovers?: boolean;
  scrapeRelatedVideos?: boolean;
}

/**
 * One apify/instagram-scraper dataset item. EXTERNAL / untrusted — every field
 * is optional and narrowed before use.
 */
export interface ApifyInstagramPost {
  /** Numeric media id — the id-space PlatformPost.platformPostId uses for IG. */
  id?: string | null;
  /** Permalink slug, e.g. `DZN3mhZBQ_Q`. */
  shortCode?: string | null;
  /** https://www.instagram.com/p/<shortCode>/ */
  url?: string | null;
  /** Reel PLAYS. Absent on images. This is the quantity IG Graph calls `views`. */
  videoPlayCount?: number | null;
  /** Legacy 3-second "video views". Lower than plays; fallback only. */
  videoViewCount?: number | null;
  likesCount?: number | null;
  commentsCount?: number | null;
  ownerUsername?: string | null;
  [key: string]: unknown;
}

/** One clockworks/tiktok-scraper dataset item. EXTERNAL / untrusted. */
export interface ApifyTikTokPost {
  /** TikTok video id — the id-space PlatformPost.platformPostId uses. */
  id?: string | null;
  /** https://www.tiktok.com/@<handle>/video/<id> */
  webVideoUrl?: string | null;
  /** Views. Same quantity the direct sync stores from research `view_count`. */
  playCount?: number | null;
  /** Likes ("hearts"). */
  diggCount?: number | null;
  commentCount?: number | null;
  shareCount?: number | null;
  [key: string]: unknown;
}

/** Strip a leading `@` and whitespace off a stored handle. */
export function normalizeHandle(username: unknown): string | null {
  const raw = clean(username);
  if (!raw) return null;
  const h = raw.startsWith("@") ? raw.slice(1).trim() : raw;
  // Both platforms allow letters, digits, dot and underscore only. Anything
  // else is a display name / url fragment we must not paste into an actor run.
  return /^[A-Za-z0-9._]{1,60}$/.test(h) ? h : null;
}

/** Profile url the Instagram actor crawls. Null when no usable handle. */
export function buildInstagramProfileUrl(account: {
  username?: string | null;
}): string | null {
  const h = normalizeHandle(account.username);
  return h ? `https://www.instagram.com/${h}/` : null;
}

/** Pull the shortcode out of an instagram.com post/reel url. */
export function extractInstagramShortcode(url: unknown): string | null {
  const u = clean(url);
  if (!u || !/instagram\.com/i.test(u)) return null;
  const m = u.match(/\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/);
  return m ? m[1] : null;
}

/** Pull the numeric video id out of a tiktok.com video url. */
export function extractTikTokVideoId(url: unknown): string | null {
  const u = clean(url);
  if (!u || !/tiktok\.com/i.test(u)) return null;
  const m = u.match(/\/video\/(\d+)/);
  return m ? m[1] : null;
}

/**
 * Every id an Instagram item could be matched by: the numeric media `id`, the
 * `shortCode`, and the shortcode parsed out of `url`. Our stored id may be in
 * EITHER space — the Graph numeric id for direct-synced rows, and whatever the
 * publishing provider handed back for PFM/Outstand rows (whose permalinkUrl is
 * indexed by shortcode) — so all of them are tried.
 */
export function instagramCandidateIds(item: ApifyInstagramPost): string[] {
  const ids = new Set<string>();
  const id = clean(item.id);
  if (id) ids.add(id);
  const sc = clean(item.shortCode);
  if (sc) ids.add(sc);
  const fromUrl = extractInstagramShortcode(item.url);
  if (fromUrl) ids.add(fromUrl);
  return [...ids];
}

/** Every id a TikTok item could be matched by: `id` and the url's video id. */
export function tiktokCandidateIds(item: ApifyTikTokPost): string[] {
  const ids = new Set<string>();
  const id = clean(item.id);
  if (id && /^\d+$/.test(id)) ids.add(id);
  const fromUrl = extractTikTokVideoId(item.webVideoUrl);
  if (fromUrl) ids.add(fromUrl);
  return [...ids];
}

/**
 * Map one Instagram item onto our metrics shape. Views take the first POSITIVE
 * of `videoPlayCount` then `videoViewCount` — plays is what IG Graph's `views`
 * metric reports, which is what lib/sync/instagram-sync.ts already stores, so
 * this path does not disagree with the writer it supplements.
 *
 * This actor exposes NO share count, so `shareCount` is always undefined and
 * the stored value is left untouched. An image post carries no view field at
 * all: views come back undefined and only likes/comments are written.
 */
export function mapInstagramMetrics(
  item: ApifyInstagramPost,
): MappedPostMetrics {
  return {
    candidateIds: instagramCandidateIds(item),
    viewCount: firstPositiveCount(item.videoPlayCount, item.videoViewCount),
    likeCount: toCount(item.likesCount),
    commentCount: toCount(item.commentsCount),
  };
}

/** Map one TikTok item onto our metrics shape. */
export function mapTikTokMetrics(item: ApifyTikTokPost): MappedPostMetrics {
  return {
    candidateIds: tiktokCandidateIds(item),
    viewCount: firstPositiveCount(item.playCount),
    likeCount: toCount(item.diggCount),
    commentCount: toCount(item.commentCount),
    shareCount: toCount(item.shareCount),
  };
}
