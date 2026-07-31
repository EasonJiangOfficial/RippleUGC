/**
 * Self-healing thumbnail serve CORE — shared by the session-scoped
 * `/api/thumbnail` route and the PUBLIC `/api/marketplace/thumbnail` route.
 *
 * Given a resolved row (thumbnailUrl + postUrl + platform), it:
 *   1. Serves the stored URL if it still resolves (mirroring ephemeral bytes to
 *      durable storage on the way through so the next expiry can't blank it).
 *   2. Recovers a fresh URL when the stored URL 403s (expired):
 *        - TikTok   → the platform's FREE oEmbed endpoint (no auth).
 *        - Instagram → a budget-tiered, negative-cached RapidAPI scraper
 *          (see the note below — there is deliberately NO IG oEmbed rung).
 *      Mirrors the recovered bytes durably and repoints the row.
 *   3. Falls back to a transparent 1×1 GIF (HTTP 200) so the UI never shows a
 *      browser broken-image glyph (callers detect it via
 *      `loadedTerminalThumbPixel`).
 *
 * Row LOADING and its auth/visibility scoping are the CALLER'S job — this
 * module only heals + serves what it is handed, so the byte-fetch + recovery
 * + durable-mirror pipeline lives in exactly ONE place.
 *
 * There is NO Instagram oEmbed rung, and this is deliberate, not a gap: an
 * earlier version of this module sent `${INSTAGRAM_APP_ID}|${INSTAGRAM_APP_SECRET}`
 * as a Facebook-Graph app access token to `graph.facebook.com/.../instagram_oembed`.
 * A live read-only probe against production credentials (2026-07-24) confirmed
 * this is a categorical mismatch, not an expired secret: `INSTAGRAM_APP_ID`/
 * `INSTAGRAM_APP_SECRET` are an "Instagram API with Instagram Login" app
 * identity (see `app/api/oauth/instagram/debug/route.ts`'s own checklist),
 * which `graph.facebook.com` app-token auth does not accept — confirmed by
 * (a) `GET graph.facebook.com/v25.0/<APP_ID>?access_token=<APP_ID>|<SECRET>`
 * returning HTTP 400 `OAuthException` code 190 ("Error validating
 * application") even for a bare identity check with no oEmbed call involved,
 * and (b) the real OAuth login flow (`api.instagram.com/oauth/access_token`)
 * behaving normally (only rejecting a deliberately-invalid `code`, never the
 * client). So the IG oEmbed rung has been failing 100% of the time since it
 * was written — there is no credential to regenerate, and owner guidance is
 * that inspiration (public creators who never connected an account) should
 * not depend on a Meta app at all. Per the owner's standing ruling
 * ("if it fails just use a scraper"), Instagram goes straight from the
 * stored-URL fast path to the RapidAPI scraper rung — budget-tiered ("bulk",
 * see SCRAPER_HEAL_TIER below) and negative-cached (see
 * `recoverFreshInstagramUrlViaScraper`) so a tile that fails scraper recovery
 * doesn't re-hit RapidAPI on every subsequent page-view. (The same category
 * error also exists in `lib/platform-posts/thumbnail-heal.ts` as a secondary
 * fallback rung for connected-account posts — a different feature, out of
 * scope here, flagged separately.)
 */
import { NextResponse } from "next/server";
import axios, { type AxiosHeaderValue } from "axios";
import { prisma } from "@/lib/prisma";
import {
  isDurableThumbnailUrl,
  mirrorThumbnailBytes,
} from "@/lib/inspiration/thumbnail-mirror";
import { normalizeStoredMediaUrl } from "@/lib/storage-url";
import { fetchInstagramPostViaRapidApi } from "@/lib/scrape/instagram-inspiration";
import { Looter2BudgetExhaustedError, type Looter2Tier } from "@/lib/scrape/looter2-budget";
import {
  classifyLooter2PostFetch,
  Looter2PaymentRequiredError,
  Looter2RateLimitError,
} from "@/lib/scrape/looter2";
import { getPublisher } from "@/lib/redis-pubsub";

/**
 * Which source model a thumbnail id belongs to. Mirrors
 * `SelfHealingThumbSource` in lib/inspiration/thumbnail-proxy.ts so the wire
 * shapes stay in lockstep.
 */
export type ThumbnailSource =
  | "TREND_VIDEO"
  | "PUBLIC_CREATOR_VIDEO"
  | "TRENDING_FORMAT_EXAMPLE"
  | "PLATFORM_POST";

/** Resolved thumbnail row — common shape across all source models. */
export interface HealableThumbnailRow {
  readonly thumbnailUrl: string | null;
  readonly postUrl: string | null;
  readonly platform: string;
}

const CACHE_SECONDS = 3600; // cache proxied images for 1 hour

/**
 * Repoint a row at a thumbnail URL. Best-effort — a write failure must never
 * block the image response. Routes to the correct model by source.
 *
 * `durable` MUST be passed explicitly, never inferred, because this helper is
 * called from BOTH kinds of write:
 *   - the "immediate improvement" recovery writes, which store a fresh but
 *     still-EPHEMERAL platform CDN url (durable: false), and
 *   - {@link persistDurable}, which stores a url `mirrorThumbnailBytes` just
 *     produced on our own storage (durable: true).
 *
 * Getting this wrong in either direction defeats the column: stamping an
 * ephemeral write would HIDE exactly the rows the sweep exists to find, and
 * failing to stamp a durable write would make a successfully healed row look
 * never-mirrored and get re-processed forever.
 */
async function updateRowThumbnail(
  id: string,
  source: ThumbnailSource,
  url: string,
  durable: boolean,
): Promise<void> {
  const mirroredAt = durable ? new Date() : null;
  try {
    if (source === "TREND_VIDEO") {
      await prisma.trendVideo
        .update({
          where: { id },
          data: { thumbnailUrl: url, thumbnailMirroredAt: mirroredAt },
        })
        .catch(() => {});
    } else if (source === "TRENDING_FORMAT_EXAMPLE") {
      await prisma.trendingFormatExampleVideo
        .update({
          where: { id },
          data: { thumbnailUrl: url, thumbnailMirroredAt: mirroredAt },
        })
        .catch(() => {});
    } else if (source === "PLATFORM_POST") {
      // The PlatformPost thumbnail lives on `mediaUrl`, not `thumbnailUrl`.
      await prisma.platformPost
        .update({
          where: { id },
          data: { mediaUrl: url, thumbnailMirroredAt: mirroredAt },
        })
        .catch(() => {});
    } else {
      await prisma.publicCreatorVideo
        .update({
          where: { id },
          data: { thumbnailUrl: url, thumbnailMirroredAt: mirroredAt },
        })
        .catch(() => {});
    }
  } catch {
    /* best-effort */
  }
}

/**
 * Narrow an axios response header value down to the `Content-Type` string we
 * actually want. Response `Content-Type` is always either a single string or
 * absent — never a number/boolean/array/AxiosHeaders instance in practice —
 * but axios's `AxiosHeaderValue` type is a union of all of those, so this
 * narrows explicitly rather than assuming the shape.
 */
function resolveContentType(value: AxiosHeaderValue | undefined): string {
  return typeof value === "string" ? value : "image/jpeg";
}

/**
 * Best-effort: persist freshly-fetched thumbnail bytes to durable storage and
 * repoint the row at the durable URL, so an ephemeral Instagram/TikTok CDN URL
 * we just successfully fetched never expires into a blank again. Never throws.
 */
async function persistDurable(
  id: string,
  source: ThumbnailSource,
  data: ArrayBuffer | Buffer,
  contentType: string,
): Promise<void> {
  try {
    const durable = await mirrorThumbnailBytes(
      id,
      Buffer.from(data as ArrayBuffer),
      contentType,
    );
    if (durable) {
      await updateRowThumbnail(id, source, durable, true);
    }
  } catch {
    /* best-effort — never block the image response */
  }
}

/**
 * Priority tier for the scraper-fallback rung's RapidAPI call
 * (lib/scrape/looter2-budget.ts). Deliberately "bulk", not "interactive":
 * this rung fires from thumbnail *page renders* — every grey tile on the
 * Inspiration grid can trigger one — not a single deliberate user action, so
 * it belongs with "popular-creator daily sync, discovery helpers, media
 * backfill" (the budget module's own "bulk" examples), not "user-triggered
 * creator refresh, single-post fetch". "bulk" self-blocks at 80% of the
 * daily looter2 budget, guaranteeing the reserved 20% headroom for genuine
 * interactive scrapes can never be starved by thumbnail healing — exactly
 * the failure mode the two-tier budget exists to prevent. RapidAPI itself is
 * currently healthy (239,952/250,000 remaining as of 2026-07-24) — the
 * constraint this tier guards against is unbounded per-pageview FANOUT, not
 * quota exhaustion.
 */
const SCRAPER_HEAL_TIER: Looter2Tier = "bulk";

/**
 * How long a confirmed scraper-recovery miss is negatively cached before the
 * scraper rung is allowed to retry the same Instagram post. Deliberately
 * NOT permanent: a transient RapidAPI/budget hiccup must not blank a tile
 * forever once the underlying issue clears, and there is no per-model
 * "unrecoverable" marker for TrendVideo/TrendingFormatExampleVideo to persist
 * one in anyway (PublicCreatorVideo's unEnrichable* columns are
 * enrichment-scoped, a different concern — see the schema doc). A Redis TTL
 * key (rather than an in-memory Map, cf. lib/platform-posts/thumbnail-heal.ts)
 * is used specifically so the guard survives across serverless instances —
 * an in-memory per-process cache would let each new Lambda/edge instance
 * re-hit RapidAPI for the same broken tile.
 */
const SCRAPER_MISS_TTL_SECONDS = 4 * 60 * 60; // 4h

function scraperMissCacheKey(postUrl: string): string {
  return `ig-thumb-heal:scraper-miss:${postUrl}`;
}

/**
 * Best-effort: has the scraper rung already failed for this exact Instagram
 * post recently? Fail-open (treats a Redis error as "no recent miss", i.e.
 * allows the attempt) — this is a fan-out guard, not a correctness guard;
 * a Redis hiccup must never permanently or incorrectly block a real attempt.
 */
async function hasRecentScraperMiss(postUrl: string): Promise<boolean> {
  try {
    const redis = getPublisher();
    const hit = await redis.get(scraperMissCacheKey(postUrl));
    return hit !== null;
  } catch {
    return false;
  }
}

/**
 * Best-effort: remember that the scraper rung failed for this post, so
 * subsequent page-views within the TTL skip straight past RapidAPI instead
 * of re-hitting it per tile render. `NX` so a losing race between concurrent
 * requests doesn't repeatedly reset the TTL. Never throws.
 */
async function recordScraperMiss(postUrl: string): Promise<void> {
  try {
    const redis = getPublisher();
    await redis.set(
      scraperMissCacheKey(postUrl),
      "1",
      "EX",
      SCRAPER_MISS_TTL_SECONDS,
      "NX",
    );
  } catch {
    /* best-effort */
  }
}

/**
 * Recover a fresh Instagram thumbnail URL via the RapidAPI looter2 scraper —
 * the ONLY recovery rung for Instagram (there is deliberately no oEmbed
 * rung; see the module-level docstring for why the old IG oEmbed call was a
 * categorical mismatch, not an expired credential, and was removed rather
 * than kept as a guaranteed-failing first hop). Per owner ruling 2026-07-24
 * ("if it fails just use a scraper"), this is what actually heals production
 * Instagram tiles.
 *
 * Delegates to `fetchInstagramPostViaRapidApi` (lib/scrape/instagram-inspiration.ts),
 * which delegates to `fetchLooter2Post` (lib/scrape/looter2.ts) — the SAME
 * single-post scraper used elsewhere, budget-gated at the "bulk" tier (see
 * {@link SCRAPER_HEAL_TIER}). Negative-cached via Redis (see
 * {@link hasRecentScraperMiss}/{@link recordScraperMiss}) so a broken tile
 * doesn't re-hit RapidAPI on every subsequent page-load — the cache expires
 * after {@link SCRAPER_MISS_TTL_SECONDS} so a post that becomes recoverable
 * later (e.g. a transient budget block clears) is retried, not blanked
 * forever.
 *
 * Pure aside from the RapidAPI call + Redis cache check: no DB writes on the
 * row itself. Never throws — returns null on any failure (recent negative
 * cache hit, budget exhausted, missing RAPIDAPI_KEY, network error, no
 * usable thumbnail in the response).
 *
 * Exported so `scripts/backfill-mirror-thumbnails.ts` (via
 * {@link recoverFreshThumbnailUrl}) reaches the same scraper rung the
 * request-time heal-on-serve core ({@link serveHealingThumbnail}) uses.
 *
 * Negative-cache write policy (measured, not theoretical — a cache-bypassing
 * backfill probe found 25 rows PROVEN recoverable, of which only 4 were
 * healed by the very next pass; the other ~21 were suppressed by miss
 * entries written during BUDGET DENIALS still inside their TTL): a
 * {@link Looter2BudgetExhaustedError} means we chose not to spend money on
 * this request — it carries ZERO information about whether the post itself
 * is recoverable, so it must NOT write a miss entry. Every OTHER failure
 * (network hiccup, missing key, empty payload, and the genuine
 * `status: false` "post is gone" case) still writes one exactly as before —
 * weakening that would defeat the anti-fanout purpose the cache exists for
 * (a broken tile re-hitting RapidAPI on every page-view).
 *
 * TASK #46 RECURRENCE, ONE PATH OVER (fixed here): that exclusion covered only
 * OUR budget gate, because the `/post` endpoint — unlike /id, /user-feeds and
 * /reels — never typed a provider 402/429 at all; a RapidAPI billing denial
 * arrived as an untyped "request-failed:402" and was therefore recorded as a
 * 4h scraper miss on a post that was never broken. The exclusion now covers
 * every PROVIDER-side denial as well ({@link isProviderDenial}). The
 * distinction that matters is not "did it fail" but "did this failure tell us
 * anything about THE POST" — a 402 and a 429 tell us nothing at all.
 */
export async function recoverFreshInstagramUrlViaScraper(
  postUrl: string,
): Promise<string | null> {
  if (await hasRecentScraperMiss(postUrl)) return null;

  let freshUrl: string | null = null;
  let isDenial = false;
  try {
    const result = await fetchInstagramPostViaRapidApi(postUrl, {
      tier: SCRAPER_HEAL_TIER,
    });
    freshUrl = result?.thumbnailUrl ?? null;
  } catch (err) {
    // A budget/provider denial (all thrown, not returned-null, by the looter2
    // layer) or any other failure — fail closed to null so the caller falls
    // through to the transparent pixel, never crashes.
    if (isProviderDenial(err)) isDenial = true;
    freshUrl = null;
  }

  if (!freshUrl && !isDenial) await recordScraperMiss(postUrl);
  return freshUrl;
}

/**
 * True when a scrape failure was a DENIAL — ours (daily budget) or the
 * provider's (HTTP 402 plan exhausted / HTTP 429 throttle) — rather than an
 * answer about the post.
 *
 * This is the single predicate the negative cache keys off. A denial means the
 * request never reached a verdict about the post's existence or its thumbnail,
 * so recording a miss for it suppresses a perfectly recoverable tile for the
 * full {@link SCRAPER_MISS_TTL_SECONDS} window for no reason. Every other
 * failure — network, empty payload, missing key, `status: false` — still
 * writes a miss, because the anti-fanout guarantee depends on it.
 */
function isProviderDenial(err: unknown): boolean {
  return (
    err instanceof Looter2BudgetExhaustedError ||
    err instanceof Looter2PaymentRequiredError ||
    err instanceof Looter2RateLimitError
  );
}

/**
 * Discriminated outcome of ONE independent recovery attempt — used by
 * lib/inspiration/thumbnail-dead-state.ts to decide whether a row should
 * ever be marked permanently dead. Deliberately distinct from the plain
 * `string | null` {@link recoverFreshInstagramUrlViaScraper} /
 * {@link recoverFreshTikTokUrl} return: those two are UNCHANGED (still used
 * by the request-time heal-on-serve core, {@link serveHealingThumbnail}, and
 * every test that already pins their behavior) — only the NEW
 * `classify*RecoveryAttempt` functions below, consumed by
 * `scripts/backfill-mirror-thumbnails.ts`, return this richer shape, so
 * dead-state tracking never doubles the number of provider calls a single
 * recovery attempt already makes.
 *
 *   - "healed"        — a fresh thumbnail URL was recovered.
 *   - "confirmed-gone" — the provider gave a REAL negative answer (Instagram
 *     RapidAPI's `status: false` envelope; TikTok oEmbed's HTTP 400) — the
 *     ONLY signal that counts toward marking a row dead.
 *   - "indeterminate" — any other failure (network hiccup, budget denial,
 *     missing key, empty/ambiguous payload) — carries no information about
 *     whether the post exists, so it resets any in-progress dead-state
 *     confirmation streak without marking anything.
 *   - "skipped"        — no fresh attempt was actually made at all (the
 *     Instagram negative cache suppressed this call) — a total no-op for
 *     dead-state purposes; it is NOT an independent attempt.
 */
export type RecoveryAttemptOutcome =
  | { kind: "healed"; url: string }
  | { kind: "confirmed-gone"; reason: string }
  | { kind: "indeterminate" }
  | { kind: "skipped" };

/**
 * Extract just the thumbnail URL from a raw looter2 /post payload — mirrors
 * the SAME field-fallback chain as `fetchInstagramPostViaRapidApi`'s mapper
 * in lib/scrape/instagram-inspiration.ts. Kept independent/duplicated here
 * (rather than importing that mapper) because {@link classifyLooter2PostFetch}
 * already makes the single network call this needs — routing back through
 * `fetchInstagramPostViaRapidApi` would require a SECOND, redundant call to
 * `fetchLooter2Post`/looter2. If the provider changes field names, update
 * BOTH places.
 */
function extractInstagramThumbnailUrl(
  media: Record<string, unknown>,
): string | null {
  const imageCandidates = (
    media.image_versions2 as Record<string, unknown> | undefined
  )?.candidates as Array<Record<string, unknown>> | undefined;
  return (
    (typeof media.display_url === "string" ? media.display_url : null) ??
    (typeof media.thumbnail_url === "string" ? media.thumbnail_url : null) ??
    (typeof imageCandidates?.[0]?.url === "string"
      ? (imageCandidates[0].url as string)
      : null) ??
    (typeof media.thumbnail === "string" ? media.thumbnail : null) ??
    (typeof media.thumbnail_src === "string" ? media.thumbnail_src : null)
  );
}

/**
 * Attempt Instagram recovery AND classify why it failed when it does — for
 * `scripts/backfill-mirror-thumbnails.ts`'s dead-state tracking ONLY (the
 * request-time heal-on-serve core keeps using
 * {@link recoverFreshInstagramUrlViaScraper} unchanged). Shares the SAME
 * negative-cache guard ({@link hasRecentScraperMiss}/{@link recordScraperMiss})
 * so calling this never causes an extra RapidAPI call beyond what a normal
 * recovery attempt would already make — if the live route or an earlier
 * backfill run already cached a miss for this post, this returns
 * `{ kind: "skipped" }` without contacting the provider.
 */
export async function classifyInstagramRecoveryAttempt(
  postUrl: string,
): Promise<RecoveryAttemptOutcome> {
  if (await hasRecentScraperMiss(postUrl)) return { kind: "skipped" };

  let outcome: RecoveryAttemptOutcome;
  let isDenial = false;
  try {
    const media = await classifyLooter2PostFetch(postUrl, {
      tier: SCRAPER_HEAL_TIER,
    });
    if (media.kind === "confirmed-gone") {
      outcome = { kind: "confirmed-gone", reason: `instagram-status-false:${media.detail}` };
    } else if (media.kind === "indeterminate") {
      outcome = { kind: "indeterminate" };
    } else {
      const url = extractInstagramThumbnailUrl(media.payload);
      outcome = url ? { kind: "healed", url } : { kind: "indeterminate" };
    }
  } catch (err) {
    if (isProviderDenial(err)) isDenial = true;
    outcome = { kind: "indeterminate" };
  }

  // Same negative-cache write policy as recoverFreshInstagramUrlViaScraper — a
  // budget OR provider denial must not poison the cache (see isProviderDenial).
  // Doubly load-bearing here: this function also feeds dead-state tracking, and
  // a denial correctly stays `indeterminate`, which RESETS any in-progress
  // confirmation streak rather than counting toward marking a row dead.
  if (outcome.kind !== "healed" && !isDenial) {
    await recordScraperMiss(postUrl);
  }
  return outcome;
}

/**
 * Attempt TikTok recovery AND classify why it failed when it does — for
 * `scripts/backfill-mirror-thumbnails.ts`'s dead-state tracking ONLY (the
 * request-time heal-on-serve core keeps using {@link recoverFreshTikTokUrl}
 * unchanged). TikTok's oEmbed endpoint has no budget/negative-cache guard
 * (it's free, no auth) so every call here is a genuine attempt — never
 * "skipped".
 */
export async function classifyTikTokRecoveryAttempt(
  postUrl: string,
): Promise<RecoveryAttemptOutcome> {
  try {
    const oembedRes = await axios.get("https://www.tiktok.com/oembed", {
      params: { url: postUrl },
      timeout: 8_000,
    });
    const url = (oembedRes.data?.thumbnail_url as string | undefined) ?? null;
    return url ? { kind: "healed", url } : { kind: "indeterminate" };
  } catch (err) {
    // Verified live (2026-07-24): TikTok's oEmbed endpoint returns HTTP 400
    // specifically when the post is gone — the one real negative answer this
    // rung can give. Every other failure (timeout, 5xx, DNS) is ambiguous.
    const status = (err as { response?: { status?: number } } | null)
      ?.response?.status;
    if (status === 400) {
      return { kind: "confirmed-gone", reason: "tiktok-oembed-http-400" };
    }
    return { kind: "indeterminate" };
  }
}

/**
 * Recover a fresh (still-ephemeral) TikTok thumbnail url via the FREE TikTok
 * oEmbed endpoint (no auth required). Pure: no DB writes, no image byte
 * fetch. Never throws — returns null on any failure. See
 * {@link recoverFreshInstagramUrlViaScraper} for why this is exported.
 */
export async function recoverFreshTikTokUrl(
  postUrl: string,
): Promise<string | null> {
  try {
    const oembedRes = await axios.get("https://www.tiktok.com/oembed", {
      params: { url: postUrl },
      timeout: 8_000,
    });
    return (oembedRes.data?.thumbnail_url as string | undefined) ?? null;
  } catch {
    return null;
  }
}

/**
 * Recover a fresh YouTube thumbnail url DETERMINISTICALLY from the post url —
 * no API call, no expiry (`i.ytimg.com/vi/<id>/hqdefault.jpg` is stable for
 * the life of the video). Pure, synchronous. Returns null when `postUrl`
 * isn't a recognisable YouTube video url. See
 * {@link recoverFreshInstagramUrlViaScraper} for why this is exported.
 */
export function recoverFreshYouTubeUrl(postUrl: string): string | null {
  const videoId = extractYouTubeVideoId(postUrl);
  return videoId
    ? `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`
    : null;
}

/**
 * Single dispatch entry point over the per-platform recovery strategies
 * above — the same fallback ladder {@link serveHealingThumbnail} uses,
 * minus the stored-URL fast path (callers already know the stored URL is
 * dead; that's why they're calling this). Instagram goes straight to the
 * RapidAPI scraper (no oEmbed rung — see the module-level docstring for
 * why), exactly like the request-time core. Pure: no DB writes, no image
 * byte fetch, never throws. Returns null for an unrecognised platform, a
 * missing `postUrl`, or when every strategy fails.
 *
 * This is what lets `scripts/backfill-mirror-thumbnails.ts` (via
 * lib/inspiration/backfill-thumbnail-selection.ts's injected
 * `deps.recoverFreshUrl`) reach the scraper rung with zero changes to the
 * backfill script itself.
 */
export async function recoverFreshThumbnailUrl(
  platform: string,
  postUrl: string | null | undefined,
): Promise<string | null> {
  if (!postUrl) return null;
  if (platform === "INSTAGRAM") return recoverFreshInstagramUrlViaScraper(postUrl);
  if (platform === "TIKTOK") return recoverFreshTikTokUrl(postUrl);
  if (platform === "YOUTUBE") return recoverFreshYouTubeUrl(postUrl);
  return null;
}

/**
 * Recover a fresh TikTok thumbnail via TikTok's free oEmbed endpoint, then
 * mirror it. Returns the image response on success, or null so the caller
 * can fall through to the transparent pixel. Never throws.
 *
 * TikTok-only: Instagram has no oEmbed rung (removed — see the module-level
 * docstring for why sending IG app credentials to `graph.facebook.com` was
 * a categorical mismatch, not an expired secret) and YouTube uses the
 * deterministic {@link recoverYouTubeThumbnail} path instead.
 */
async function recoverThumbnailViaTikTokOEmbed(
  postUrl: string,
  id: string,
  source: ThumbnailSource,
): Promise<NextResponse | null> {
  try {
    const freshUrl = await recoverFreshTikTokUrl(postUrl);
    if (!freshUrl) return null;

    // Immediate improvement: store the fresh (still-ephemeral) URL.
    await updateRowThumbnail(id, source, freshUrl, false);

    const imgRes = await axios.get(freshUrl, {
      responseType: "arraybuffer",
      timeout: 8_000,
    });
    if (imgRes.status === 200 && imgRes.data) {
      const ct = resolveContentType(imgRes.headers["content-type"]);
      // Upgrade to a durable mirror so the freshly-recovered thumbnail can't
      // expire into a blank again.
      await persistDurable(id, source, imgRes.data, ct);
      return new NextResponse(imgRes.data, {
        headers: {
          "Content-Type": ct,
          "Cache-Control": `public, max-age=${CACHE_SECONDS}, stale-while-revalidate=86400`,
        },
      });
    }
  } catch {
    // oEmbed failed — caller falls through.
  }
  return null;
}

/**
 * Recover a fresh Instagram thumbnail via the RapidAPI scraper — the ONLY
 * Instagram recovery rung (no oEmbed precedes it; see the module-level
 * docstring), then mirror it. Mirrors
 * {@link recoverThumbnailViaTikTokOEmbed}'s shape exactly. Returns the image
 * response on success, or null so the caller falls through to the
 * transparent pixel. Never throws.
 */
async function recoverThumbnailViaScraper(
  postUrl: string,
  id: string,
  source: ThumbnailSource,
): Promise<NextResponse | null> {
  try {
    const freshUrl = await recoverFreshInstagramUrlViaScraper(postUrl);
    if (!freshUrl) return null;

    // Immediate improvement: store the fresh (still-ephemeral) URL.
    await updateRowThumbnail(id, source, freshUrl, false);

    const imgRes = await axios.get(freshUrl, {
      responseType: "arraybuffer",
      timeout: 8_000,
    });
    if (imgRes.status === 200 && imgRes.data) {
      const ct = resolveContentType(imgRes.headers["content-type"]);
      // Upgrade to a durable mirror so the freshly-recovered thumbnail can't
      // expire into a blank again.
      await persistDurable(id, source, imgRes.data, ct);
      return new NextResponse(imgRes.data, {
        headers: {
          "Content-Type": ct,
          "Cache-Control": `public, max-age=${CACHE_SECONDS}, stale-while-revalidate=86400`,
        },
      });
    }
  } catch {
    // Scraper-recovered URL fetch failed — caller falls through.
  }
  return null;
}

/**
 * Extract the YouTube video id from a watch / youtu.be / shorts / embed URL.
 * Returns null when the URL isn't a recognisable YouTube video URL. YouTube
 * thumbnails on `i.ytimg.com` are DETERMINISTIC and never expire, so once we
 * have the id we can reconstruct a fresh thumbnail with zero API calls — the
 * same strategy the PlatformPost heal core uses.
 */
function extractYouTubeVideoId(url: string): string | null {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    if (host === "youtu.be") {
      const id = u.pathname.split("/").filter(Boolean)[0];
      return id || null;
    }
    if (host === "youtube.com" || host === "m.youtube.com") {
      const v = u.searchParams.get("v");
      if (v) return v;
      // /shorts/<id>, /embed/<id>, /v/<id>
      const parts = u.pathname.split("/").filter(Boolean);
      if (
        parts.length >= 2 &&
        (parts[0] === "shorts" || parts[0] === "embed" || parts[0] === "v")
      ) {
        return parts[1] || null;
      }
    }
  } catch {
    /* unparseable — no id */
  }
  return null;
}

/**
 * Recover a YouTube thumbnail deterministically from the post URL: no API, no
 * oEmbed, no expiry. Fetches `i.ytimg.com/vi/<id>/hqdefault.jpg`, mirrors it
 * durably, and repoints the row. Returns the image response or null so the
 * caller falls through to the transparent pixel. Never throws.
 */
async function recoverYouTubeThumbnail(
  postUrl: string,
  id: string,
  source: ThumbnailSource,
): Promise<NextResponse | null> {
  const freshUrl = recoverFreshYouTubeUrl(postUrl);
  if (!freshUrl) return null;
  try {
    await updateRowThumbnail(id, source, freshUrl, false);
    const imgRes = await axios.get(freshUrl, {
      responseType: "arraybuffer",
      timeout: 8_000,
    });
    if (imgRes.status === 200 && imgRes.data) {
      const ct = resolveContentType(imgRes.headers["content-type"]);
      await persistDurable(id, source, imgRes.data, ct);
      return new NextResponse(imgRes.data, {
        headers: {
          "Content-Type": ct,
          "Cache-Control": `public, max-age=${CACHE_SECONDS}, stale-while-revalidate=86400`,
        },
      });
    }
  } catch {
    // i.ytimg fetch failed — caller falls through.
  }
  return null;
}

/** A transparent 1×1 GIF — the terminal placeholder so feeds never show the
 *  browser's broken-image glyph (detected client-side via
 *  `loadedTerminalThumbPixel`). */
function transparentPixel(): NextResponse {
  const pixel = Buffer.from(
    "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
    "base64",
  );
  return new NextResponse(pixel, {
    status: 200,
    headers: {
      "Content-Type": "image/gif",
      "Cache-Control": "public, max-age=60",
    },
  });
}

/**
 * Heal + serve a thumbnail for an already-loaded row. This is the shared
 * core: stored-URL fast path → per-platform recovery (Instagram: RapidAPI
 * scraper directly, no oEmbed; TikTok: free oEmbed; YouTube: deterministic
 * reconstruction) → durable mirror → transparent pixel. Always resolves to
 * a 200 image response (never throws, never leaks).
 */
export async function serveHealingThumbnail(
  id: string,
  source: ThumbnailSource,
  row: HealableThumbnailRow,
): Promise<NextResponse> {
  // 1. Try fetching the stored thumbnail URL (fast if still valid).
  //
  // The stored value is host-swapped onto the CDN first when it is a bare
  // `<bucket>.s3.<region>.amazonaws.com` URL (thousands of rows were written
  // while MEDIA_CDN_URL was unset). Without this, every one of those rows 403s
  // the moment the bucket stops allowing anonymous reads and falls through to
  // the PAID recovery ladder below — a RapidAPI scrape per Instagram tile —
  // before finally serving a blank pixel. Only the host changes; CloudFront
  // fronts the same bucket with the same keys via OAC. No-ops when
  // MEDIA_CDN_URL is unset, so local dev keeps its current behaviour.
  const storedThumbnailUrl = normalizeStoredMediaUrl(row.thumbnailUrl);
  if (storedThumbnailUrl) {
    try {
      const res = await axios.get(storedThumbnailUrl, {
        responseType: "arraybuffer",
        timeout: 8_000,
        headers: {
          "User-Agent":
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15",
        },
      });

      if (res.status === 200 && res.data) {
        const contentType = resolveContentType(res.headers["content-type"]);
        // Self-heal: if the stored URL is an ephemeral CDN URL (not yet
        // mirrored), persist these bytes durably so the next expiry can't blank
        // it. One-time per thumbnail — once durable, this branch is skipped.
        if (!isDurableThumbnailUrl(row.thumbnailUrl)) {
          await persistDurable(id, source, res.data, contentType);
        }
        return new NextResponse(res.data, {
          headers: {
            "Content-Type": contentType,
            "Cache-Control": `public, max-age=${CACHE_SECONDS}, stale-while-revalidate=86400`,
          },
        });
      }
    } catch {
      // URL expired — fall through to platform recovery.
    }
  }

  // 2. Recover a fresh thumbnail per platform (the only way to refresh a CDN
  //    URL that already expired):
  //      - Instagram → RapidAPI scraper rung directly (owner ruling
  //        2026-07-24, budget-tiered + negative-cached — see
  //        recoverFreshInstagramUrlViaScraper). There is deliberately NO IG
  //        oEmbed rung here: the module-level docstring documents why the
  //        old `graph.facebook.com` app-token call was a categorical
  //        mismatch (Instagram-Login app credentials, not a Facebook app
  //        identity) that failed 100% of the time, not an expired secret.
  //      - TikTok    → free TikTok oEmbed (verified working, no auth).
  //      - YouTube   → DETERMINISTIC i.ytimg.com reconstruction (no API). A
  //        YouTube stored URL rarely expires, but a legacy/odd row can point at
  //        a dead variant — before this branch it fell straight to the blank
  //        pixel; now it self-repairs like the PlatformPost heal core.
  if (row.postUrl) {
    if (row.platform === "INSTAGRAM") {
      const recoveredViaScraper = await recoverThumbnailViaScraper(
        row.postUrl,
        id,
        source,
      );
      if (recoveredViaScraper) return recoveredViaScraper;
    } else if (row.platform === "TIKTOK") {
      const recovered = await recoverThumbnailViaTikTokOEmbed(
        row.postUrl,
        id,
        source,
      );
      if (recovered) return recovered;
    } else if (row.platform === "YOUTUBE") {
      const recovered = await recoverYouTubeThumbnail(row.postUrl, id, source);
      if (recovered) return recovered;
    }
  }

  // 3. All strategies failed — return a transparent 1×1 pixel.
  return transparentPixel();
}
