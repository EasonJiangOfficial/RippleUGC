/**
 * Pure mapping + URL logic for ingesting Facebook post metrics from the Apify
 * `facebook-posts-scraper` actor (KoJrdxJCTtpon81KY).
 *
 * NO DB, NO worker, NO Next.js imports — this module is imported by BOTH the
 * Railway worker (worker/facebook-metrics-refresh.ts) and its unit tests, so it
 * stays side-effect-free (Watch-Out rail: never couple worker and app code —
 * shared PURE logic lives in lib/).
 *
 * Actor reality (verified against the live actor build + a live probe run on
 * 2026-07-17, fixture __tests__/fixtures/facebook-posts-scraper.sample.json):
 * the actor accepts Facebook PAGE urls (`startUrls`) and returns the N
 * most-recent posts per page (capped by `resultsLimit`, a per-RUN budget). It
 * does NOT accept a list of individual post urls, so metrics are collected ONE
 * actor run per page and matched back to our PlatformPost rows by post id.
 */

import {
  buildMetricsUpdate,
  clean,
  firstPositiveCount,
  hasWritableMetrics,
  toCount,
  type MappedPostMetrics,
  type PostMetricsUpdate,
} from "./metrics-update";

/** The locked vendor actor id (owner decision — do not swap). */
export const APIFY_FACEBOOK_POSTS_ACTOR_ID = "KoJrdxJCTtpon81KY";

const FACEBOOK_HOST_RE = /(?:facebook\.com|fb\.com|fb\.watch)/i;

/** Input accepted by the actor (the subset we use). `startUrls` = FB PAGE urls. */
export interface ApifyFacebookInput {
  startUrls: { url: string }[];
  resultsLimit?: number;
  onlyPostsNewerThan?: string;
}

/**
 * One dataset item returned by the actor. This is EXTERNAL / untrusted input —
 * every field is optional and narrowed before use. Field names verified against
 * the live probe fixture.
 */
export interface ApifyFacebookPost {
  /** Post permalink, e.g. https://www.facebook.com/reel/{reelSlugId}/ */
  url?: string | null;
  /** Alternate canonical url, e.g. https://www.facebook.com/{pageId}/posts/{postId} */
  topLevelUrl?: string | null;
  /** Numeric FB post id as string — matches the /posts/{id} segment. */
  postId?: string | null;
  /** The page url we submitted (echoed from startUrls) — run-level correlation. */
  inputUrl?: string | null;
  /** View count — present on video/reel posts, ABSENT on photo posts. */
  viewsCount?: number | null;
  /** Fallback view field seen on some video items. */
  videoPostViewCount?: number | null;
  /** Aggregate reactions ("likes") count. NOTE: topReactionsCount is the count
   * of distinct reaction TYPES (0-6), not a total — do not use it for likes. */
  likes?: number | null;
  comments?: number | null;
  shares?: number | null;
  [key: string]: unknown;
}

/**
 * Metrics mapped onto the repo's PlatformPost columns. `undefined` means
 * "unknown" (field absent / not a usable number) — the no-overwrite guard
 * leaves such fields untouched so a failed/partial payload never clobbers a
 * real stored value.
 */
export type MappedFacebookMetrics = MappedPostMetrics;

/** The PlatformPost update payload the metrics map to (partial by design). */
export type FacebookMetricsUpdate = PostMetricsUpdate;

/**
 * Build a Facebook PAGE url the actor can crawl from a connected account.
 * Prefers the explicit FB Page id, falls back to `platformUserId` (which IS the
 * FB Page id for FACEBOOK accounts, per normalize-facebook-post-id), then the
 * username handle. Returns null when no usable identifier exists — the caller
 * skips that account.
 */
export function buildFacebookPageUrl(account: {
  fbPageId?: string | null;
  platformUserId?: string | null;
  username?: string | null;
}): string | null {
  const id = clean(account.fbPageId) ?? clean(account.platformUserId);
  if (id) return `https://www.facebook.com/${encodeURIComponent(id)}`;
  const handle = clean(account.username);
  if (handle) {
    const h = handle.startsWith("@") ? handle.slice(1) : handle;
    // Only build a handle url from a plausible FB username (no spaces/slashes).
    if (/^[A-Za-z0-9.]+$/.test(h)) return `https://www.facebook.com/${h}`;
  }
  return null;
}

/**
 * Pull the numeric post/reel/video id out of a Facebook url. Handles /reel/,
 * /videos/, /posts/, /watch?v=, /permalink/ and story_fbid forms. Returns null
 * for opaque `pfbid...` slugs (no numeric id) and non-facebook urls.
 */
export function extractFacebookPostId(url: unknown): string | null {
  const u = clean(url);
  if (!u || !FACEBOOK_HOST_RE.test(u)) return null;
  const patterns = [
    /\/reel\/(\d+)/,
    /\/videos\/(\d+)/,
    /\/posts\/(\d+)/,
    /\/permalink\/(\d+)/,
    /[?&]v=(\d+)/,
    /story_fbid=(\d+)/,
  ];
  for (const re of patterns) {
    const m = u.match(re);
    if (m) return m[1];
  }
  return null;
}

/**
 * All ids an Apify item could be matched by: its `postId` plus ids parsed from
 * its `url` (the /reel/ slug) and `topLevelUrl` (the /posts/ id). These often
 * differ, and our stored platformPostId may be in either id-space (publish-time
 * reel id vs the PFM feed's canonicalized post id), so we try all of them.
 */
export function apifyItemCandidateIds(item: ApifyFacebookPost): string[] {
  const ids = new Set<string>();
  const pid = clean(item.postId);
  if (pid && /^\d+$/.test(pid)) ids.add(pid);
  for (const candidate of [item.url, item.topLevelUrl]) {
    const id = extractFacebookPostId(candidate);
    if (id) ids.add(id);
  }
  return [...ids];
}

/**
 * Map one raw Apify dataset item onto our metrics shape. `viewCount` takes the
 * first POSITIVE of `viewsCount` then `videoPostViewCount` (a `0` primary must
 * not shadow a real fallback). Engagement counts are the raw non-negative
 * integer (a real `0` is preserved here as data; the no-overwrite write guard
 * in `buildFacebookMetricsUpdate` is what decides never to persist a `0`). All
 * counts are `undefined` when the source field is absent/unusable.
 */
export function mapApifyPostMetrics(
  item: ApifyFacebookPost,
): MappedFacebookMetrics {
  return {
    candidateIds: apifyItemCandidateIds(item),
    viewCount: firstPositiveCount(item.viewsCount, item.videoPostViewCount),
    likeCount: toCount(item.likes),
    commentCount: toCount(item.comments),
    shareCount: toCount(item.shares),
  };
}

/**
 * Build the PlatformPost update payload from mapped metrics, applying the
 * no-overwrite guard: a field is written ONLY when we have a usable value, so a
 * failed/partial/photo payload never clobbers a real stored value with 0/null.
 *
 * EVERY count requires `> 0` before it is written (mirrors instagram-sync's
 * refresh guard: a 0 / absent read is dropped, never written). This is the
 * dual-writer safety rail — the PFM feed sync writes these SAME columns, so a
 * sparse Apify item must never clobber a real stored like/comment/share/view
 * with a 0. `viewCount`, when written, also stamps `viewsSyncedAt` — matching
 * the repo rule that the freshness watermark moves ONLY when view data was
 * actually pulled.
 *
 * Returns `{}` when nothing is writable — the caller then skips the DB write.
 */
export const buildFacebookMetricsUpdate = buildMetricsUpdate;

export { hasWritableMetrics };
