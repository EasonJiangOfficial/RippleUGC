/**
 * Pure mapping + URL logic for ingesting Facebook post metrics from the Apify
 * `facebook-posts-scraper` actor (KoJrdxJCTtpon81KY).
 *
 * NO DB, NO worker, NO Next.js imports — this module is imported by BOTH the
 * Railway worker (worker/facebook-metrics-refresh.ts) and its unit tests, so it
 * stays side-effect-free (Watch-Out rail: never couple worker and app code —
 * shared PURE logic lives in lib/).
 *
 * Actor reality: the actor accepts Facebook PAGE **or personal-profile** urls
 * (`startUrls`) and returns the N most-recent posts per start url (capped by
 * `resultsLimit`, a per-RUN budget). It does NOT accept a list of individual
 * post urls, so metrics are collected ONE actor run per start url and matched
 * back to our PlatformPost rows by post id.
 *
 * SCOPE OF THE 2026-07-17 PROBE — read this before re-narrowing the comment.
 * The recorded probe run (fixture
 * __tests__/fixtures/facebook-posts-scraper.sample.json) submitted a PAGE
 * vanity url (facebook.com/BBCEarth), so it demonstrates Page support and says
 * NOTHING about profiles either way. Until 2026-08-09 this docblock read
 * "the actor accepts Facebook PAGE urls", which turned the scope of one probe
 * into an asserted product limitation. Personal-profile support is
 * owner-confirmed (he configured the actor himself) and is what
 * worker/facebook-profile-discover.ts depends on. Do not re-word this back
 * into a limitation without a probe that actually tested a profile url.
 *
 * Only two fields in the recorded payload are Page-specific (`pageName`,
 * `pageAdLibrary`); nothing in this module keys off either, so the mapper is
 * shape-identical for a profile item.
 */

/** The locked vendor actor id (owner decision — do not swap). */
export const APIFY_FACEBOOK_POSTS_ACTOR_ID = "KoJrdxJCTtpon81KY";

const FACEBOOK_HOST_RE = /(?:facebook\.com|fb\.com|fb\.watch)/i;

/**
 * Input accepted by the actor (the subset we use). `startUrls` = FB Page **or
 * personal-profile** urls (see the module docblock on the scope of the
 * 2026-07-17 Page-only probe).
 */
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
  /** The start url we submitted (echoed from startUrls) — run-level correlation. */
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
export interface MappedFacebookMetrics {
  /** Ids to match against PlatformPost.platformPostId (any candidate may hit). */
  candidateIds: string[];
  viewCount?: number;
  likeCount?: number;
  commentCount?: number;
  shareCount?: number;
}

/** The PlatformPost update payload the metrics map to (partial by design). */
export interface FacebookMetricsUpdate {
  viewCount?: number;
  likeCount?: number;
  commentCount?: number;
  shareCount?: number;
  viewsSyncedAt?: Date;
}

function clean(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length > 0 ? t : null;
}

/**
 * Coerce an unknown into a non-negative integer count, or `undefined` when it
 * is not a usable number (null / NaN / negative / non-finite / non-number).
 * `undefined` = "unknown" and is skipped by the no-overwrite guard.
 */
function toCount(v: unknown): number | undefined {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return undefined;
  return Math.trunc(v);
}

/**
 * Pick the first source that yields a POSITIVE count. Unlike `a ?? b` (which
 * only skips null/undefined and would keep a real `0`), this skips a `0`/absent
 * primary and falls through to the next source — so `{viewsCount: 0,
 * videoPostViewCount: 42}` resolves to 42 instead of dropping the real 42.
 * Returns `undefined` when no source is a usable positive count.
 */
function firstPositiveCount(...vals: unknown[]): number | undefined {
  for (const v of vals) {
    const n = toCount(v);
    if (n !== undefined && n > 0) return n;
  }
  return undefined;
}

/**
 * Build a crawlable Facebook url (Page **or** personal profile) for a connected
 * account. Prefers the explicit FB Page id, falls back to `platformUserId`
 * — which is the FB Page id for PFM Page rows (per normalize-facebook-post-id)
 * and the canonical numeric profile id / vanity handle for METRICS_ONLY
 * profile rows (lib/apify/facebook-profile.ts writes it) — then the username
 * handle. Returns null when no usable identifier exists: the caller skips that
 * account.
 *
 * NAMED FOR THE CAPABILITY, NOT THE VENDOR SHAPE. This was
 * `buildFacebookPageUrl` until 2026-08-09; a function whose NAME asserts "Page"
 * re-misleads the next reader no matter what the comment says. No back-compat
 * alias — a dead alias is its own kind of lie.
 *
 * A vanity handle only builds a url when it matches /^[A-Za-z0-9.]+$/, so a
 * display name with a space, or a raw `profile.php?id=<n>` string, returns
 * null. Profile claims therefore store the PARSED numeric id in
 * `platformUserId`, never the pasted url.
 */
export function buildFacebookCrawlUrl(account: {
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
 *
 * DO NOT "FIX" THE pfbid CASE BY ACCEPTING THE SLUG. `pfbid…` permalinks are
 * PER-VIEWER and non-stable — the same post yields a different slug to a
 * different session — so keying `PlatformPost.platformPostId` on one would mint
 * a duplicate row on every scrape pass (and, for a campaign-attached account,
 * pay for the same video twice). Personal-profile VIDEO and REEL permalinks
 * carry numeric ids and extract cleanly; text/photo/share permalinks are the
 * ones that drop, and RippleUGC pays on video views. The profile discovery job
 * COUNTS what it skips (`itemsSkippedNoId`) instead of guessing. If that
 * counter ever shows profile VIDEOS arriving with only a pfbid, the fix is to
 * key on `feedbackId` (base64 of `feedback:<numeric postId>`, stable), never to
 * widen this extractor.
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
export function buildFacebookMetricsUpdate(
  metrics: MappedFacebookMetrics,
  now: Date = new Date(),
): FacebookMetricsUpdate {
  const update: FacebookMetricsUpdate = {};
  if (metrics.viewCount != null && metrics.viewCount > 0) {
    update.viewCount = metrics.viewCount;
    update.viewsSyncedAt = now;
  }
  if (metrics.likeCount != null && metrics.likeCount > 0) {
    update.likeCount = metrics.likeCount;
  }
  if (metrics.commentCount != null && metrics.commentCount > 0) {
    update.commentCount = metrics.commentCount;
  }
  if (metrics.shareCount != null && metrics.shareCount > 0) {
    update.shareCount = metrics.shareCount;
  }
  return update;
}

/** True when the update payload has at least one writable field. */
export function hasWritableMetrics(update: FacebookMetricsUpdate): boolean {
  return Object.keys(update).length > 0;
}
