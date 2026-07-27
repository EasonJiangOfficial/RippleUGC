/**
 * Niche-wide trending-video discovery.
 *
 * The Inspiration v2 ingestion pipeline needs *niche-wide* trending videos,
 * not a single creator's feed. This module discovers TikTok videos for a
 * niche seed term via the RapidAPI tiktok-api23 provider.
 *
 * ## Why this file was rewritten (2026-07-26) — ingestion was at ZERO
 *
 * Until this change the ONLY discovery strategy was tiktok-api23's
 * `/api/challenge/info` → `/api/challenge/posts` pair. LIVE-PROBED 2026-07-26
 * with the production RapidAPI key:
 *
 *   GET /api/challenge/info?challengeName=fyp           → HTTP 204, 0 bytes
 *   GET /api/challenge/posts?challengeId=229207&count=5 → HTTP 204, 0 bytes
 *
 * i.e. the WHOLE challenge family is dead, not just the id lookup that #973 /
 * #984 documented — even handing `/api/challenge/posts` a known-good challenge
 * id returns an empty 204. That is why niche ingestion had flatlined: every
 * hashtag, every tick, produced zero rows.
 *
 * The replacement is `/api/search/video` on the SAME already-paid-for host,
 * live-probed the same day and healthy:
 *
 *   GET /api/search/video?keyword=fitness&cursor=0&search_id=0
 *     → HTTP 200, ~66 KB, { item_list: [9-10 items], cursor, has_more, ... }
 *
 * Verified across the keywords `fitness`, `#fitness`, `healthfitness`,
 * `skincare`: 100% of returned items carried `id`, `author.uniqueId`,
 * `video.cover`, `stats.playCount > 0` and `createTime > 0`, and each item is
 * shape-identical to an `/api/user/posts` list item — so it is mapped through
 * the SAME {@link mapTikTokItem} the creator-feed scrape uses rather than a
 * parallel mapper that could drift. Paging by `cursor` was verified to return
 * a disjoint page (0/10 overlap between page 1 and page 2).
 *
 * Known characteristics of the search surface, measured rather than assumed:
 *   - It is a RELEVANCE search, not a recency feed. Sampled result ages ranged
 *     from 0.1 to ~2,200 days, with the median swinging between ~24 and ~419
 *     days run-to-run for the same keyword. `publish_time` / `publishTime` /
 *     `sort_type` params were probed and are NOT honoured (passing
 *     `publish_time=30` returned an OLDER set than the baseline), so recency
 *     cannot be pushed upstream. {@link preferRecent} biases the returned slice
 *     client-side instead — a stable partition, never a filter, so yield is
 *     unchanged.
 *   - `has_more` comes back `0` even when the next cursor page is populated, so
 *     it is deliberately ignored; paging stops on an empty page or a
 *     non-advancing cursor.
 *
 * ## Instagram
 *
 * `discoverInstagramByHashtag` was removed in #984 with the IPRoyal proxy and
 * is NOT restored here. See the note at the bottom of this file for the
 * live-probe evidence — the IG surface we already pay for returns no video
 * posts at all, so there is nothing honest to ship.
 *
 * Discovery is best-effort: an empty array is returned (not thrown) if every
 * strategy fails — the ingestion worker treats that as "nothing new".
 */
import axios from "axios";
import {
  meterRapidApiRequest,
  captureRapidApiHeaders,
} from "@/lib/capacity/instrument";
import {
  ensureTikTokApi23Budget,
  TikTokApi23BudgetExhaustedError,
} from "./tiktok-api23-budget";
import { getPublisher } from "@/lib/redis-pubsub";
import type { HealthAlertRow } from "@/lib/email/admin-alerts";
import { mapTikTokItem, type InspirationVideoData } from "./tiktok-inspiration";

/** Canonical RapidAPI host for the tiktok-api23 integration. */
const TIKTOK_API23_HOST = "tiktok-api23.p.rapidapi.com";
const TIKTOK_API23_BASE = `https://${TIKTOK_API23_HOST}`;

export interface DiscoveredVideo extends InspirationVideoData {
  /** Public account handle that posted the video (without @). */
  creatorHandle: string;
}

/**
 * Hard cap on `/api/search/video` pages fetched for ONE seed term.
 *
 * The provider returns 9–10 items per page, and the only caller
 * (lib/inspiration/ingest.ts) asks for at most PER_HASHTAG_LIMIT = 20, so two
 * pages normally satisfies a request. The cap bounds worst-case spend at 4
 * metered calls per seed even if the provider starts returning short pages —
 * the same order of magnitude as the 2 calls the (dead) challenge pair cost,
 * so restoring discovery does NOT change the ingestion cron's cost profile.
 */
const MAX_SEARCH_PAGES = 4;

/**
 * Default "fresh enough for a trend corpus" window used by
 * {@link preferRecent}. Overridable with `TREND_DISCOVERY_MAX_AGE_DAYS`.
 */
export const DEFAULT_TREND_MAX_AGE_DAYS = 365;

/**
 * Turn a niche name / slug into hashtag seeds. "Health & Fitness" → ["healthfitness", "health", "fitness"].
 * Multi-word names also yield the concatenated tag, mirroring how creators tag content.
 */
export function hashtagsForNiche(name: string, slug?: string): string[] {
  const tags = new Set<string>();
  const words = name
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3);

  if (words.length > 0) tags.add(words.join(""));
  for (const w of words) tags.add(w);
  if (slug) tags.add(slug.replace(/-/g, ""));

  return Array.from(tags).slice(0, 4);
}

/** Resolve the recency window, ignoring junk env values. */
function trendMaxAgeDays(): number {
  const raw = process.env.TREND_DISCOVERY_MAX_AGE_DAYS;
  if (raw === undefined || raw.trim() === "") return DEFAULT_TREND_MAX_AGE_DAYS;
  const n = Number(raw.trim());
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_TREND_MAX_AGE_DAYS;
}

/**
 * Bias a discovered batch toward recent posts, then trim to `limit`.
 *
 * This is a STABLE PARTITION, never a filter: everything inside the recency
 * window keeps its relative order and moves ahead of everything outside it,
 * and stale items are still returned when there aren't enough fresh ones. So
 * it can never lower yield below what the raw provider order would have
 * produced for the same `limit` — it only changes WHICH items survive the trim
 * when a page over-delivered.
 *
 * Needed because `/api/search/video` is a relevance search whose results
 * routinely include multi-year-old videos (measured: up to ~2,200 days) and
 * whose upstream recency params are not honoured — see this module's doc.
 *
 * Items with a missing/invalid `postedAt` are treated as stale rather than
 * dropped: an undatable video is still a real video, it just shouldn't
 * outrank a dated fresh one.
 */
export function preferRecent<T extends { postedAt: Date }>(
  videos: readonly T[],
  limit: number,
  now: number = Date.now(),
): T[] {
  if (limit <= 0) return [];
  const cutoff = now - trendMaxAgeDays() * 24 * 60 * 60 * 1000;
  const fresh: T[] = [];
  const stale: T[] = [];
  for (const v of videos) {
    const t = v.postedAt instanceof Date ? v.postedAt.getTime() : NaN;
    if (Number.isFinite(t) && t >= cutoff) fresh.push(v);
    else stale.push(v);
  }
  return [...fresh, ...stale].slice(0, limit);
}

// ─── TikTok discovery ───────────────────────────────────────────────────────

/**
 * Discover trending TikTok videos for a niche seed term.
 *
 * Strategy 1 (live, primary): tiktok-api23 `/api/search/video` keyword search.
 * Strategy 2 (documented dead leg): the `/api/challenge/info` →
 * `/api/challenge/posts` pair, which has returned empty 204s for every input
 * since 2026-07. It is retained — behind strategy 1, and only reached when
 * strategy 1 yields nothing — rather than deleted, so that (a) discovery
 * self-heals the moment the provider repairs the endpoint, and (b) the
 * once-per-day WARN in {@link alertChallengeInfoDead} keeps a live signal on
 * provider state. Its cost is at most ONE extra metered call, and only for a
 * seed term the working path already came up empty on.
 *
 * PR-A item 9: runs at "bulk" tiktok-api23 budget tier — every current caller
 * (lib/inspiration/ingest.ts's ingestNiche, via worker/trend-ingest.ts) is a
 * cron/discovery path, never a direct user-triggered request, so there is no
 * "interactive" caller to protect headroom for here (unlike the per-creator
 * scraper in tiktok-inspiration.ts, which IS shared with interactive callers).
 * Gate-block falls through to the existing "return []" best-effort contract —
 * discovery already treats an empty result as "nothing new", never a hard
 * error.
 */
export async function discoverTikTokByHashtag(
  hashtag: string,
  limit = 20,
): Promise<DiscoveredVideo[]> {
  const tag = hashtag.replace(/^#/, "").trim();
  if (!tag) return [];

  const rapidApiKey = process.env.RAPIDAPI_KEY;
  if (!rapidApiKey) return [];

  // ── Strategy 1: keyword search (the path that actually returns videos).
  try {
    await ensureTikTokApi23Budget("bulk");
    const videos = await tiktokSearchViaRapidApi(tag, rapidApiKey, limit);
    if (videos.length > 0) return preferRecent(videos, limit);
    console.warn(
      `[hashtag-discovery] tiktok-api23 search returned 0 videos for "${tag}" — ` +
        `falling back to the (known-dead) challenge endpoints`,
    );
  } catch (err) {
    logStrategyFailure("search/video", tag, err);
  }

  // ── Strategy 2: the dead challenge leg — see this function's doc.
  try {
    await ensureTikTokApi23Budget("bulk");
    const videos = await tiktokHashtagViaRapidApi(tag, rapidApiKey, limit);
    if (videos.length > 0) return preferRecent(videos, limit);
  } catch (err) {
    logStrategyFailure("challenge/info", tag, err);
  }

  return [];
}

/** Uniform per-strategy warn log; budget blocks get their own phrasing. */
function logStrategyFailure(strategy: string, tag: string, err: unknown): void {
  if (err instanceof TikTokApi23BudgetExhaustedError) {
    console.warn(
      `[hashtag-discovery] TikTok ${strategy} skipped — ${err.message}`,
    );
    return;
  }
  console.warn(
    `[hashtag-discovery] TikTok ${strategy} failed for "${tag}": ${
      err instanceof Error ? err.message : String(err)
    }`,
  );
}

/**
 * Strategy 1 — page tiktok-api23's `/api/search/video` for a seed term.
 *
 * Response shape (live-verified 2026-07-26):
 *   { item_list: [ …/api/user/posts-shaped items… ], cursor, has_more, extra }
 *
 * Paging notes, all measured rather than assumed:
 *   - `cursor` is echoed back as the NEXT offset (0 → 12 → 24). Paging stops
 *     when a page is empty or the cursor fails to advance, NOT on `has_more`,
 *     which the provider returns as `0` even when the next page is populated.
 *   - `search_id: "0"` is what the verified probe used; the response's own
 *     `log_pb.impr_id` is deliberately NOT threaded through because that
 *     variant was never probed. Ids are deduped locally regardless, so a
 *     provider that ever repeats an item across pages cannot create duplicate
 *     TrendVideo rows.
 *
 * The budget gate is re-checked before every page AFTER the first (the caller
 * already gated page 1) so a long paging run cannot walk past the bulk
 * ceiling. If the budget runs out mid-run we return the pages already paid for
 * rather than discarding them.
 */
async function tiktokSearchViaRapidApi(
  tag: string,
  apiKey: string,
  limit: number,
): Promise<DiscoveredVideo[]> {
  const headers = {
    "X-RapidAPI-Key": apiKey,
    "X-RapidAPI-Host": TIKTOK_API23_HOST,
  };

  const out: DiscoveredVideo[] = [];
  const seen = new Set<string>();
  let cursor = "0";

  for (let page = 0; page < MAX_SEARCH_PAGES && out.length < limit; page++) {
    if (page > 0) {
      try {
        await ensureTikTokApi23Budget("bulk");
      } catch (err) {
        if (err instanceof TikTokApi23BudgetExhaustedError) {
          console.warn(
            `[hashtag-discovery] search paging stopped at page ${page} — ${err.message}`,
          );
          break;
        }
        throw err;
      }
    }

    meterRapidApiRequest("rapidapi:tiktok-api23");
    const res = await axios.get(`${TIKTOK_API23_BASE}/api/search/video`, {
      params: { keyword: tag, cursor, search_id: "0" },
      headers,
      timeout: 20_000,
    });
    captureRapidApiHeaders(TIKTOK_API23_HOST, res.headers);

    const raw: unknown = res.data?.item_list ?? res.data?.data?.item_list;
    const list = Array.isArray(raw) ? raw : [];
    if (list.length === 0) break;

    // Take the WHOLE page — we already paid for it. The surplus over `limit`
    // is what gives preferRecent something to choose between.
    for (const item of list) {
      const video = mapSearchItem(item);
      if (!video) continue;
      if (seen.has(video.platformVideoId)) continue;
      seen.add(video.platformVideoId);
      out.push(video);
    }

    const rawNext = res.data?.cursor;
    const nextCursor =
      rawNext === undefined || rawNext === null ? "" : String(rawNext);
    if (!nextCursor || nextCursor === cursor) break;
    cursor = nextCursor;
  }

  return out;
}

/**
 * Adapt ONE search / challenge item to {@link DiscoveredVideo}.
 *
 * Delegates field extraction to {@link mapTikTokItem} — the same mapper the
 * creator-feed scrape and the single-post detail fetch use — because a search
 * item is shape-identical to an `/api/user/posts` list item (verified live
 * 2026-07-26: `id`, `desc`, `author.uniqueId`, `video.cover`,
 * `stats`/`statsV2`, `createTime` present on 100% of sampled items). Reusing
 * it also inherits the empty-id guard and, importantly, the `mediaUrl: null`
 * rule — `item.video.playAddr` is Akamai-edge-blocked and must never be
 * persisted (see tiktok-inspiration.ts's module doc).
 */
function mapSearchItem(item: unknown): DiscoveredVideo | null {
  if (!item || typeof item !== "object") return null;
  const record = item as Record<string, unknown>;
  const author = (record.author ?? {}) as Record<string, unknown>;
  const handle =
    typeof author.uniqueId === "string" && author.uniqueId.trim()
      ? author.uniqueId.trim()
      : "unknown";
  const base = mapTikTokItem(record, handle);
  if (!base) return null;
  return { ...base, creatorHandle: handle };
}

/**
 * Strategy 2 — the DEAD challenge leg, retained deliberately.
 *
 * LIVE-VERIFIED 2026-07 and re-verified 2026-07-26: BOTH
 * `/api/challenge/info` (given any hashtag, including top-traffic tags like
 * #fyp) and `/api/challenge/posts` (given a known-good challenge id) return
 * HTTP 204 with an empty body. This is a provider-side contract break on the
 * challenge family specifically — `/api/user/info`, `/api/user/posts` and
 * `/api/search/video` on the same host all return normal JSON. No replacement
 * challenge endpoint exists (`/api/challenge/search` and `/api/hashtag/info`
 * both 404).
 *
 * It is kept behind strategy 1 so discovery recovers automatically if the
 * provider fixes it, and so the once-a-day alert keeps reporting on it. A
 * distinct, specific reason is logged on every call (cheap); the admin alert
 * is deduped to once/day so a chatty cron doesn't spam inboxes — see
 * {@link alertChallengeInfoDead}.
 */
async function tiktokHashtagViaRapidApi(
  tag: string,
  apiKey: string,
  limit: number,
): Promise<DiscoveredVideo[]> {
  const headers = {
    "X-RapidAPI-Key": apiKey,
    "X-RapidAPI-Host": TIKTOK_API23_HOST,
  };

  // Resolve the hashtag to a challenge ID, then fetch its posts.
  meterRapidApiRequest("rapidapi:tiktok-api23");
  const infoRes = await axios.get(`${TIKTOK_API23_BASE}/api/challenge/info`, {
    params: { challengeName: tag },
    headers,
    timeout: 15_000,
  });
  captureRapidApiHeaders(TIKTOK_API23_HOST, infoRes.headers);
  const challengeId: string | undefined =
    infoRes.data?.challengeInfo?.challenge?.id;
  if (!challengeId) {
    if (infoRes.status === 204) {
      void alertChallengeInfoDead(tag).catch(() => {});
      throw new Error(
        `tiktok-api23 challenge/info returned empty 204 for #${tag} — ` +
          `endpoint appears provider-broken, not a per-hashtag miss`,
      );
    }
    throw new Error(`No challenge id for #${tag}`);
  }

  meterRapidApiRequest("rapidapi:tiktok-api23");
  const postsRes = await axios.get(`${TIKTOK_API23_BASE}/api/challenge/posts`, {
    params: { challengeId, count: Math.min(limit, 30), cursor: "0" },
    headers,
    timeout: 20_000,
  });
  captureRapidApiHeaders(TIKTOK_API23_HOST, postsRes.headers);

  const items: unknown =
    postsRes.data?.data?.itemList ?? postsRes.data?.itemList;
  const list = Array.isArray(items) ? items : [];

  const out: DiscoveredVideo[] = [];
  for (const item of list.slice(0, limit)) {
    const video = mapSearchItem(item);
    if (video) out.push(video);
  }
  return out;
}

/**
 * Sent once per UTC day (Redis SET NX EX dedupe — mirrors
 * tiktok-api23-budget.ts's alertBudgetExhausted exactly) the first time the
 * tiktok-api23 challenge/info endpoint is observed returning its broken
 * empty-204 response.
 *
 * WARN severity, digest-batched. Since the 2026-07-26 rewrite this leg is a
 * FALLBACK, so reaching it at all means the primary `/api/search/video` path
 * also came up empty for that seed term — worth a daily note, but it does not
 * break any user-facing request and no longer means "discovery is dead", so a
 * CRITICAL immediate email would over-alert. Best-effort — every failure here
 * is logged and swallowed, never blocks discovery.
 */
async function alertChallengeInfoDead(sampleTag: string): Promise<void> {
  try {
    const day = new Date().toISOString().slice(0, 10);
    const redis = getPublisher();
    const claimed = await redis.set(
      `tiktok-hashtag:challenge-info-dead:${day}`,
      "1",
      "EX",
      48 * 60 * 60,
      "NX",
    );
    if (claimed !== "OK") return; // someone already alerted today

    // Lazy import keeps the email/outbox (and its Prisma surface) out of the
    // discovery hot path's import graph — it only loads on the first dead
    // response of a day. Mirrors tiktok-api23-budget.ts's identical lazy
    // import for the same reason.
    const { sendHealthAlertDigest } = await import("@/lib/email/admin-alerts");

    const row: HealthAlertRow = {
      id: `tiktok-hashtag-challenge-info-dead-${day}`,
      severity: "WARN",
      source: "hashtag-discovery",
      code: "tiktok-challenge-info-empty-204",
      message:
        `tiktok-api23's /api/challenge/info endpoint is still returning HTTP 204 ` +
        `(empty body) for real hashtags (e.g. #${sampleTag}) instead of the ` +
        `expected {challengeInfo.challenge.id} JSON — a provider-side contract ` +
        `break on the whole challenge family (/api/challenge/posts returns 204 ` +
        `for a known-good challenge id too), not a per-hashtag miss. Since ` +
        `2026-07-26 this is only a FALLBACK leg: niche discovery runs on ` +
        `/api/search/video, which is healthy. Seeing this row means the search ` +
        `path ALSO returned nothing for #${sampleTag} on this tick — check the ` +
        `[hashtag-discovery] logs for the search/video outcome before assuming ` +
        `the challenge endpoint is the problem.`,
      occurrenceCount: 1,
      lastSeenAt: new Date(),
    };
    await sendHealthAlertDigest([row], `tiktok-hashtag-challenge-info-dead:${day}`);
  } catch (err) {
    console.warn(
      `[hashtag-discovery] failed to send challenge-info-dead alert:`,
      err instanceof Error ? err.message : String(err),
    );
  }
}

// ─── Instagram: NOT restored, and here is exactly why ────────────────────────
//
// `discoverInstagramByHashtag` scraped IG's public hashtag web API behind the
// IPRoyal residential proxy and was deleted in #984 when that proxy was
// cancelled. The obvious candidate replacement is `fetchTagFeed` in
// lib/scrape/looter2-discovery.ts — the instagram-looter2 `/tag-feeds`
// endpoint, on a RapidAPI host this repo ALREADY pays for and already calls
// successfully for creator feeds. It was live-probed on 2026-07-26 and it is
// NOT a viable trend-video source:
//
//   GET /tag-feeds?query=fitness  → 200, 155 KB, 34 recent + 0 top nodes
//   GET /tag-feeds?query=skincare → 200,         22 recent + 9 top nodes
//
//   * ZERO video posts. Across all four calls every single node was
//     `__typename: "GraphImage"` or `"GraphSidecar"`; `is_video === true`
//     appeared 0 times and `video_view_count` was absent everywhere. TrendVideo
//     is a VIDEO corpus — this surface returns photos.
//   * `owner` carries ONLY `{ id }` — no `username` on any node. Every row
//     would land with `creatorHandle: "unknown"`, a required and user-visible
//     field. Resolving it would cost one extra looter2 call PER POST (~30 per
//     tag per niche per tick), an order-of-magnitude spend increase, and would
//     still not produce a single video.
//   * `edge_liked_by.count` / `edge_media_to_comment.count` are 0 on most
//     nodes and `video_view_count` is never present, so the velocity ranking
//     TrendVideoMetric exists to feed would have nothing to rank on.
//
// So IG discovery is not "one wiring change away" — the paid surface does not
// carry Reels. Restoring it needs a genuinely different provider (an IG
// hashtag/Reels API returning `GraphVideo` nodes with owner usernames and play
// counts) or a residential proxy to go back to IG's own web API. Shipping
// `fetchTagFeed` here would have produced handle-less, view-less, VIDEO-less
// rows — ingestion that looks restored and is not. It is deliberately left
// unwired; `fetchTagFeed` stays in looter2-discovery.ts as the un-wired helper
// it has always been.
//
// ─── RE-CONFIRMED INDEPENDENTLY, 2026-07-26 ─────────────────────────────────
//
// The finding above was re-probed from scratch rather than taken on trust,
// because everything below hangs off it. ONE call per endpoint, against the
// production key. instagram-looter2 and tiktok-api23 are the ONLY two RapidAPI
// hosts this repo references at all, so instagram-looter2 IS the Instagram
// budget — there is no other subscribed host to fall back to.
//
//   GET /tag-feeds?query=skincare
//     → HTTP 200, 164,720 bytes
//     → hashtag block keys: edge_hashtag_to_media, edge_hashtag_to_top_posts,
//       edge_hashtag_to_content_advisory. There is NO reels/clips edge.
//     → recent: 32 nodes — GraphSidecar ×19, GraphImage ×13.
//       `is_video === true` ×0. `video_view_count` present ×0.
//       every node's `owner` object carries exactly one key: `id`.
//     → top: 0 nodes.
//
// Identical to the earlier probe on a different tag: zero videos, zero view
// counts, zero usernames. This surface returns PHOTOS, and TrendVideo is a video
// corpus. (It is also the origin of the `ref:instagram:<numeric_id>` placeholder
// creators another branch is repairing — `owner.id` with no username is all IG's
// tag feed has ever given us.)
//
// The one remaining mechanically-viable route on this host was measured too, and
// rejected on cost and on what it actually is:
//
//   GET /search?query=skincare&select=users
//     → HTTP 200, 55 users, 55/55 carrying BOTH a lossless string `pk` and a
//       `username`. Feeding those pks to the already-proven `/reels?id=` endpoint
//       WOULD yield real reels with real handles and real play counts.
//
// It is still the wrong thing to ship:
//   * It is not trend discovery. `/search?select=users` matches ACCOUNT NAMES,
//     not content — "skincare" returns accounts called skincare-something. The
//     TikTok replacement searches VIDEOS by keyword; this searches handles.
//   * The spend does not fit. It costs 1 search + N reels calls per seed term,
//     and `hashtagsForNiche` emits up to 4 seeds per niche on an HOURLY cron
//     across 15 niches: ~1,080 looter2 calls/day at the most restrained setting
//     (1 seed, 2 creators) and ~5,760 at 4 seeds × 3 creators. The looter2 daily
//     budget is 2,250 with a bulk ceiling of 1,800 (lib/scrape/looter2-budget.ts),
//     and that ceiling exists to protect INTERACTIVE creator refreshes. A trend
//     lane cannot eat half-to-triple the whole account's daily budget.
//
// CONCLUSION: Instagram niche discovery cannot currently be restored, and the
// honest deliverable is to say so rather than half-wire it. What would change
// the answer: a different provider (an IG hashtag/Reels API returning video
// nodes with owner usernames and play counts) — NOT a code change here, and NOT
// yt-dlp or a scrape proxy (owner ruling, PR #78).
//
// The absence is not silent. worker/trend-ingest.ts's per-platform watchdog
// (checkPlatformFreshness) is armed for INSTAGRAM and stays quiet only for as
// long as the platform has never produced a metric sample; the day IG discovery
// starts writing and then silently drops back to zero, it alerts.
