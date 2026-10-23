/**
 * Fetch public Instagram profile videos.
 *
 * RapidAPI Instagram Looter2 is the SOLE provider — both the scrape-creator
 * refresh path and the popular-creator sync path use it exclusively.
 *
 * This module previously also exported `scrapeInstagramViaWebApi`, a free
 * scrape of IG's public web API (used by the popular-creator sync path as a
 * resilience backstop when Looter2 failed/returned empty — see
 * lib/popular-creator-sync.ts). It depended on the IPRoyal residential proxy
 * to have any chance of getting past IG's bot detection from a datacenter
 * IP. IPRoyal is out of credit and won't be topped up (owner decision), so
 * that strategy was removed along with the proxy helper
 * (lib/scrape/proxy.ts) — the sync path is now Looter2-only and surfaces a
 * clean scrapeError when Looter2 fails, same as the refresh path already did.
 *
 * RapidAPI provider note
 * ──────────────────────
 * This module previously called `instagram-scraper-stable-api`. We migrated
 * to `instagram-looter2` (irrors-apis) in May 2026 for cheaper, more
 * consistent quotas. The looter2 contract is owned by `./looter2.ts`; the
 * helpers below are the public surface — they keep their original names
 * and types so callers (refresh-public-creator.ts, fetch-single-video.ts,
 * tests) don't need to change.
 */
import {
  cutoffDateFor,
  DEFAULT_CUTOFF_DAYS,
  shouldStopAtPost,
  type IncrementalSyncOptions,
} from "./incremental-sync";
import { extractProviderDisplayName } from "@/lib/inspiration/creator-display-name";
import {
  fetchLooter2Post,
  classifyLooter2PostFetch,
  fetchLooter2Reels,
  fetchLooter2UserFeed,
  resolveInstagramUserId,
  isUserNotFoundMessage,
  Looter2RateLimitError,
  Looter2PaymentRequiredError,
} from "./looter2";
import {
  Looter2BudgetExhaustedError,
  type Looter2Tier,
} from "./looter2-budget";

/**
 * The canonical `platformVideoId` for one raw Instagram media object.
 *
 * ─── Precision ────────────────────────────────────────────────────────────
 * IG's `pk` is a 19-digit 64-bit integer that arrives on the wire as an
 * UNQUOTED JSON number. A plain `JSON.parse` (axios's default response
 * transform) rounds it to a float64 before any code here runs, so the
 * `String(...)` below would faithfully stringify an already-corrupted value.
 * The looter2 fetchers therefore parse with `LOSSLESS_JSON_TRANSFORM`
 * (lib/scrape/lossless-json.ts), which delivers `pk` as an exact decimal
 * STRING. This function must never coerce it back through a numeric type.
 *
 * ─── Suffix ───────────────────────────────────────────────────────────────
 * `pk` is the bare media id; `id` is the same id with a `_<ownerId>` suffix
 * ("3900557621921709539_787132"). Stripping the suffix keeps one id space
 * whichever field the endpoint populated — the feed/reels merge key and the
 * row we upsert under have to agree, or the same post lands twice.
 */
export function igMediaIdOf(media: Record<string, unknown>): string | null {
  const raw = media.pk ?? media.id;
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const id = String(raw).split("_")[0];
  return id.length > 0 ? id : null;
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
  /**
   * The video author's human-readable name, when the FEED payload carried
   * one — IG `user.full_name` / `owner.full_name`, TikTok `author.nickname`.
   * Already run through `extractProviderDisplayName`
   * (lib/inspiration/creator-display-name.ts), so it is either a real name or
   * `null`; never a handle echo, never whitespace.
   *
   * Added 2026-07-27 to close PR #1119's explicitly-deferred follow-up: the
   * daily feed sync could not fill `PublicCreator.displayName` because THIS
   * type carried no author name, so the string already sitting in the payload
   * we parse on every tick was discarded. `lib/popular-creator-sync.ts` and
   * `lib/scrape/refresh-public-creator.ts` now apply it fill-if-null via
   * `feedDisplayNameFill`. Zero extra API calls — same billed request.
   *
   * OPTIONAL and nullable on purpose: not every payload shape carries an
   * author object, and a missing name must never blank a name we already
   * hold. Producers that have no author source at all (the PFM-preferred
   * refresh path, oEmbed fallbacks) simply leave it undefined.
   */
  authorDisplayName?: string | null;
}

/**
 * Coerce an IG response field to a finite non-negative count.
 *
 * IG payloads can return numeric strings ("12345"), `null`, `undefined`,
 * or the literal "N/A" for legacy fields the platform never backfilled.
 * `Number("N/A")` and `Number(undefined)` both yield `NaN`, which Prisma
 * silently coerces to 0 on int writes — making "no data" indistinguishable
 * from a real zero count downstream. Funnel every count through this
 * helper so the mapper is the single source of truth for what counts as a
 * valid count.
 */
function toFiniteCount(v: unknown): number {
  // Share the same validation predicate as `firstFiniteCount` so single-
  // field paths cannot silently turn `true` into `1`, an empty string into
  // 0, etc. (codex round-2 low finding).
  if (v == null) return 0;
  if (typeof v === "boolean") return 0;
  if (typeof v === "string" && v.trim() === "") return 0;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

/**
 * Pick the first candidate that coerces to a finite non-negative number.
 *
 * Using a `??` chain like `video_play_count ?? play_count ?? ...` is unsafe
 * for IG payloads: `??` only short-circuits on null/undefined, so an
 * upstream field set to the literal string "N/A" or "" would be *selected*
 * by the chain and then collapse to 0 in {@link toFiniteCount}, even when
 * a valid lower-priority field is present. This helper walks the list
 * left-to-right and returns the first value that is itself a finite
 * non-negative number — falling through "N/A"/null/undefined to the next
 * candidate. Returns 0 only when every candidate is unusable.
 */
function firstFiniteCount(...candidates: unknown[]): number {
  for (const c of candidates) {
    // Skip the values that `Number(...)` quietly turns into a "valid" zero
    // (or, in the case of `true`, a 1) and would otherwise be selected as
    // the chain's winner ahead of a real lower-priority field:
    //   - null / undefined            (field absent)
    //   - blank or whitespace string  (IG often returns "" / "   ")
    //   - booleans                    (Number(false)===0, Number(true)===1)
    if (c == null) continue;
    if (typeof c === "boolean") continue;
    if (typeof c === "string" && c.trim() === "") continue;
    const n = Number(c);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return 0;
}

/**
 * Result wrapper for the cutoff-aware scrape path.
 *
 * `cutoffApplied` is true when the incremental-sync rule actually fired
 * (i.e., we hit a known + > 30d-old post and stopped). When the result
 * `videos` array is empty AND `cutoffApplied` is true, the caller should
 * treat the scrape as SUCCESSFUL with no new content — NOT as a failure
 * worth falling through to a different scraper.
 *
 * When `cutoffApplied` is false (no incremental options passed, or the
 * walker drained the whole feed without hitting the stop signal), an
 * empty array means the scraper found no content at all — treat as a
 * real empty / failure per the existing fallback semantics.
 */
export interface ScrapeIgRapidApiResult {
  videos: InspirationVideoData[];
  cutoffApplied: boolean;
}

/**
 * Scrape Instagram videos using the primary RapidAPI provider.
 * Uses instagram-looter2.p.rapidapi.com.
 *
 * Implementation note (fetch strategy, May 2026)
 * ──────────────────────────────────────────────
 * IG's per-endpoint view-count exposure is uneven:
 *   - `/reels` ALWAYS includes `play_count` per the docs — it's the
 *     canonical source. Items are wrapped in `media: {...}`.
 *   - `/user-feeds` includes `play_count` in practice for clip items,
 *     but covers ALL post types (static images, carousels, IGTV) — not
 *     just reels. Static posts legitimately have no view count.
 *   - `/post` includes `video_play_count` for reels but is per-URL, not
 *     a feed endpoint.
 *
 * The merged-fetch strategy is therefore:
 *   1. Fetch `/reels` first → reels with verified play_count.
 *   2. Fetch `/user-feeds` second → static posts + any clip items the
 *      /reels endpoint missed (e.g., very recent reels that haven't
 *      indexed into the reels-only view yet).
 *   3. Merge by `platformVideoId`, with /reels taking precedence (their
 *      view counts are authoritative).
 *
 * This is opt-in via the `includeReelsBoost` option (default true). The
 * legacy single-call path (`/user-feeds` only) is preserved for tests
 * and as a graceful fallback when /reels errors out.
 *
 * Looter2's endpoints take a NUMERIC IG user_id, not a username. We
 * call {@link resolveInstagramUserId} first (DB-cached after the first
 * hit) so a steady-state refresh consumes one RapidAPI request per
 * fetched endpoint, not two.
 *
 * Pagination — each endpoint returns up to 50 items per call:
 *   - /reels: cursor in `paging_info.max_id`, more in `paging_info.more_available`
 *   - /user-feeds: cursor in `next_max_id`, more in `more_available`
 * We page each independently until either `limit` items collected, the
 * cursor is exhausted, or the per-endpoint safety cap (5 pages × 50)
 * is hit.
 *
 * Optional `incremental` options enable the 30-day / already-known cutoff
 * — see {@link IncrementalSyncOptions} for the rule. When set, posts that
 * are BOTH older than the cutoff AND in `knownPlatformPostIds` are
 * dropped post-fetch so the caller's upsert loop is shorter.
 *
 * To distinguish "empty because cutoff fired" from "empty because the
 * scrape failed", call {@link scrapeInstagramViaRapidApiWithCutoff}
 * instead — its result exposes a `cutoffApplied` flag.
 */
export async function scrapeInstagramViaRapidApi(
  targetUsername: string,
  limit = 50,
  incremental?: IncrementalSyncOptions,
  tier: Looter2Tier = "interactive",
): Promise<InspirationVideoData[]> {
  const result = await scrapeInstagramViaRapidApiWithCutoff(
    targetUsername,
    limit,
    incremental,
    tier,
  );
  return result.videos;
}

/**
 * Same as {@link scrapeInstagramViaRapidApi} but returns a structured
 * result so callers can distinguish "cutoff fired, no new content" from
 * a successful provider response with zero videos. Used by
 * `refreshPublicCreator` to classify empty incremental refreshes correctly.
 */
export async function scrapeInstagramViaRapidApiWithCutoff(
  targetUsername: string,
  limit = 50,
  incremental?: IncrementalSyncOptions,
  /**
   * Daily-budget priority tier (see ./looter2-budget). Defaults to
   * "interactive" (user-triggered refresh); deferrable batch callers
   * (popular-creator sync, media backfill) pass "bulk" so they stop at the
   * 80% daily ceiling and leave headroom for users. A budget-exhausted
   * {@link Looter2BudgetExhaustedError} is rethrown UN-wrapped from every
   * catch below so callers can identify it by instanceof.
   */
  tier: Looter2Tier = "interactive",
): Promise<ScrapeIgRapidApiResult> {
  // Eager env check so callers fail loudly (instead of the resolver
  // returning a more cryptic error message a few stack frames in).
  if (!process.env.RAPIDAPI_KEY) {
    throw new Error("No RAPIDAPI_KEY configured for Instagram Looter2 scraping.");
  }

  const cleanUsername = targetUsername.replace(/^@/, "");
  console.log(`[IG Inspiration] Scraping @${cleanUsername} via RapidAPI (looter2)`);

  // ── 1) Resolve handle → numeric user_id (DB-cached). ────────────────────
  // First-call cost: one extra RapidAPI request to /id?username=. Every
  // subsequent refresh hits the cache and skips this entirely.
  let userId: string;
  try {
    userId = await resolveInstagramUserId(cleanUsername, { tier });
  } catch (err) {
    // Budget exhaustion must propagate UN-wrapped — bulk callers stop their
    // loops on the typed error (instanceof check).
    if (err instanceof Looter2BudgetExhaustedError) throw err;
    if (err instanceof Looter2RateLimitError) throw err;
    // HTTP 402 must propagate UN-wrapped for the same reason: re-wrapping it
    // in a plain Error erased the type AND the structural `status`, leaving
    // the alert layer to guess from message text — which is how a billing
    // outage got filed as SCRAPE_RATE_LIMITED for 422 occurrences.
    if (err instanceof Looter2PaymentRequiredError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Looter2 user-id resolution failed: ${msg}`);
  }

  // ── 2) Page through /reels FIRST (canonical play_count), then /user-feeds
  //       for non-reel posts (static images / IGTV / older content).
  //       Merge by platformVideoId — /reels wins on conflict because its
  //       view counts are authoritative.
  // ──────────────────────────────────────────────────────────────────────
  const MAX_PAGES = 5;
  const PAGE_SIZE = Math.min(limit, 50);
  let didReResolve = false;

  /**
   * Page through a single feed endpoint with the shared stale-id
   * self-heal logic. Returns the accumulated raw items.
   */
  type FeedFetcher = (
    id: string,
    opts: { count?: number; maxId?: string; tier?: Looter2Tier },
  ) => Promise<{ items: Array<Record<string, unknown>>; nextMaxId: string | null; hasMore: boolean }>;

  const pageThrough = async (
    label: string,
    fetcher: FeedFetcher,
    cap: number,
  ): Promise<Array<Record<string, unknown>>> => {
    const collected: Array<Record<string, unknown>> = [];
    let cursor: string | null = null;
    for (let page = 0; page < MAX_PAGES && collected.length < cap; page++) {
      let pageResult;
      try {
        pageResult = await fetcher(userId, {
          count: PAGE_SIZE,
          maxId: cursor ?? undefined,
          tier,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // Stale-cached-id self-heal — one retry per scrape, shared
        // across /reels + /user-feeds. If both endpoints report the id
        // as stale on the first attempt, we re-resolve once and retry
        // the same page.
        if (!didReResolve && isUserNotFoundMessage(msg)) {
          didReResolve = true;
          console.warn(
            `[IG Inspiration] Looter2 reports user_id=${userId} stale for @${cleanUsername}; re-resolving once`,
          );
          try {
            userId = await resolveInstagramUserId(cleanUsername, {
              forceRefresh: true,
              tier,
            });
          } catch (resolveErr) {
            if (resolveErr instanceof Looter2BudgetExhaustedError) throw resolveErr;
            if (resolveErr instanceof Looter2RateLimitError) throw resolveErr;
            if (resolveErr instanceof Looter2PaymentRequiredError) throw resolveErr;
            const rm = resolveErr instanceof Error ? resolveErr.message : String(resolveErr);
            throw new Error(
              `Looter2 user-id re-resolution failed for @${cleanUsername}: ${rm}`,
            );
          }
          page--;
          continue;
        }
        throw err;
      }

      if (pageResult.items.length === 0) break;
      collected.push(...pageResult.items);

      if (!pageResult.hasMore || !pageResult.nextMaxId) break;
      cursor = pageResult.nextMaxId;

      if (collected.length < cap) {
        await new Promise((r) => setTimeout(r, 250 + Math.random() * 250));
      }
    }
    console.log(
      `[IG Inspiration] Looter2 ${label} returned ${collected.length} items for @${cleanUsername}`,
    );
    return collected;
  };

  // /reels first — authoritative play_count.
  let reelItems: Array<Record<string, unknown>> = [];
  let reelsError: Error | null = null;
  try {
    reelItems = await pageThrough("/reels", fetchLooter2Reels, limit);
  } catch (err) {
    // Budget exhausted mid-scrape: /user-feeds would hit the same gate, so
    // continuing only burns a pointless check. Propagate the typed error
    // now (the creator re-syncs after the worker/provider backoff).
    if (err instanceof Looter2BudgetExhaustedError) throw err;
    if (err instanceof Looter2RateLimitError) throw err;
    // HTTP 402 must propagate UN-wrapped for the same reason: re-wrapping it
    // in a plain Error erased the type AND the structural `status`, leaving
    // the alert layer to guess from message text — which is how a billing
    // outage got filed as SCRAPE_RATE_LIMITED for 422 occurrences.
    if (err instanceof Looter2PaymentRequiredError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    reelsError = err instanceof Error ? err : new Error(msg);
    // /reels is best-effort: if it fails, log and continue with
    // /user-feeds-only. Don't let a reels-endpoint outage block
    // refreshes of creators who have both reels and static posts.
    console.warn(
      `[IG Inspiration] /reels failed for @${cleanUsername}, falling back to /user-feeds only: ${msg}`,
    );
  }

  // /user-feeds second — picks up static posts + any clip items that
  // weren't surfaced in /reels.
  let feedItems: Array<Record<string, unknown>> = [];
  try {
    feedItems = await pageThrough("/user-feeds", fetchLooter2UserFeed, limit);
  } catch (err) {
    if (err instanceof Looter2BudgetExhaustedError) throw err;
    if (err instanceof Looter2RateLimitError) throw err;
    // HTTP 402 must propagate UN-wrapped for the same reason: re-wrapping it
    // in a plain Error erased the type AND the structural `status`, leaving
    // the alert layer to guess from message text — which is how a billing
    // outage got filed as SCRAPE_RATE_LIMITED for 422 occurrences.
    if (err instanceof Looter2PaymentRequiredError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    // /user-feeds is the primary path — if it fails AND /reels also
    // returned nothing, surface the provider error. If we have /reels
    // data, continue with what we have.
    if (reelItems.length === 0) {
      throw new Error(`Looter2 /user-feeds failed and /reels returned no data: ${msg}`);
    }
    console.warn(
      `[IG Inspiration] /user-feeds failed for @${cleanUsername}, continuing with /reels-only (${reelItems.length} reels): ${msg}`,
    );
  }

  // Merge: /reels wins on conflict (authoritative view counts).
  // Index by platformVideoId (pk ?? id) so we dedupe across endpoints.
  const merged = new Map<string, Record<string, unknown>>();
  for (const item of feedItems) {
    const k = igMediaIdOf(item);
    if (k) merged.set(k, item);
  }
  for (const item of reelItems) {
    const k = igMediaIdOf(item);
    if (k) merged.set(k, item); // overwrite — /reels wins
  }
  const rawPosts: Array<Record<string, unknown>> = Array.from(merged.values());

  if (rawPosts.length === 0) {
    if (reelsError) {
      throw new Error(
        `Looter2 /reels failed and /user-feeds returned 0 items for @${cleanUsername}: ${reelsError.message}`,
      );
    }
    console.warn(`[IG Inspiration] Looter2 returned 0 posts for @${cleanUsername}`);
    return { videos: [], cutoffApplied: false };
  }

  console.log(
    `[IG Inspiration] Looter2 merged ${rawPosts.length} posts for @${cleanUsername} ` +
      `(/reels=${reelItems.length}, /user-feeds=${feedItems.length})`,
  );

  // Incremental-sync cutoff precomputed once per scrape — when supplied,
  // a post that is BOTH older than `cutoffDays` AND already in our DB is
  // SKIPPED (not upserted). See lib/scrape/incremental-sync.ts for the rule.
  //
  // We do NOT break the page-loop on the first cutoff hit even though
  // looter2 returns newest-first in practice: the /user-feeds endpoint
  // does not formally promise strict ordering, and a recent post could
  // appear after a known-old one in the same page. Filter-only is
  // strictly safer than break-on-first-hit and costs nothing in API
  // calls (we'd page until limit anyway) — same approach the PFM walker
  // uses. (codex round-2 P1.)
  // `cutoffDays: null` means "never skip a post for its age" — the
  // inspiration library's setting, so an old post it already shows still
  // picks up a current view count. See incremental-sync.ts#cutoffDays.
  const cutoffEnabled = incremental !== undefined && incremental.cutoffDays !== null;
  const knownIds = incremental?.knownPlatformPostIds ?? new Set<string>();
  const cutoffBoundary = cutoffEnabled
    ? cutoffDateFor(incremental?.cutoffDays ?? DEFAULT_CUTOFF_DAYS)
    : null;
  let cutoffSkipCount = 0;

  // Filter to video content only (media_type 2 = video/reel) and map.
  //
  // Looter2 /user-feeds returns IG's V1 item shape directly. A few alternate
  // responses (the V2 GraphQL variant on /user-feeds2, or items echoed
  // under `node` from cursored profile timelines) nest the media object
  // one level deep — checking `post.node` first keeps the mapper resilient
  // to that variation without a separate code path.
  const videos: InspirationVideoData[] = [];
  for (const post of rawPosts) {
    // The looter2 response type is intentionally loose (Record<string,
    // unknown>) — IG's V1 media shape has ~80 fields and a strict type
    // would be brittle to add. We cast through `any` only at the mapper
    // boundary; every read is guarded by an existence check or coerced
    // through the firstFiniteCount/toFiniteCount helpers below.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const media: any = (post as any)?.node ?? post;
    // media_type 2 = video, product_type "clips" = reel
    const isVideo = media.media_type === 2 || media.product_type === "clips" || media.video_versions;
    if (!isVideo) continue;

    const rawCaption =
      media.caption?.text ??
      (typeof media.caption === "string" ? media.caption : null) ??
      media.edge_media_to_caption?.edges?.[0]?.node?.text ??
      null;

    // Skip rows with no usable platformVideoId — otherwise they'd collide
    // on the unique (creatorId, platformVideoId) DB constraint as empty
    // strings. Shares `igMediaIdOf` with the feed/reels merge key above so
    // the id we dedupe on and the id we store are always the same string.
    const platformVideoId = igMediaIdOf(media);
    if (!platformVideoId) continue;

    // Robust timestamp handling — IG payloads can return:
    //   - taken_at (seconds), or
    //   - taken_at_timestamp (seconds, GraphQL shape), or
    //   - millisecond-scale values (>10^12) from some endpoints.
    //
    // When the timestamp is genuinely unknown (both fields absent / 0 /
    // garbage) we MUST NOT default to `new Date()` (now): a synthetic
    // "now" makes a genuinely-old post look fresh, which (1) defeats the
    // incremental cutoff for that post — shouldStopAtPost computes
    // `now < cutoff = false` so a known-old item is re-upserted forever —
    // and (2) feeds recency/trending ranking (viral-velocity, trends) as
    // if the post just dropped. Default to the epoch sentinel instead: a
    // valid Date (safe for the non-null DB column) that reads as clearly
    // old, so the cutoff can fire and ranking treats it as stale.
    const rawTakenAt = Number(media.taken_at ?? media.taken_at_timestamp ?? 0);
    let postedAt = new Date(0);
    if (Number.isFinite(rawTakenAt) && rawTakenAt > 0) {
      const ms = rawTakenAt > 1e12 ? rawTakenAt : rawTakenAt * 1000;
      const d = new Date(ms);
      if (!Number.isNaN(d.getTime())) postedAt = d;
    }

    // Incremental cutoff: SKIP (don't upsert) posts that are BOTH older
    // than the cutoff AND already stored — recent posts are always
    // rescraped for fresh metrics, and unknown-but-old posts (backfill
    // gaps) are kept so we close them on this pass. Filter-only — see
    // the long comment above the loop for why we don't `break` here.
    if (cutoffBoundary && shouldStopAtPost(postedAt, platformVideoId, knownIds, cutoffBoundary)) {
      cutoffSkipCount++;
      continue;
    }

    videos.push({
      platformVideoId,
      caption: rawCaption,
      // The author's real name, when this item's payload carried a user
      // object — free (no extra request), and the ONLY displayName source
      // the daily sync has for a creator whose weekly profile-endpoint
      // cadence has not come round. See extractFeedAuthorDisplayName.
      authorDisplayName: extractFeedAuthorDisplayName(media, cleanUsername),
      thumbnailUrl:
        media.image_versions2?.candidates?.[0]?.url ??
        media.thumbnail_url ??
        media.display_url ??
        null,
      mediaUrl:
        media.video_versions?.[0]?.url ??
        media.video_url ??
        null,
      postUrl: (() => {
        const code = media.code ?? media.shortcode;
        if (code) return `https://www.instagram.com/reel/${code}/`;
        // `platformVideoId` (not the raw `pk`/`id`) so the fallback URL is
        // built from the same suffix-stripped, precision-exact id we store.
        return `https://www.instagram.com/reel/${platformVideoId}/`;
      })(),
      viewCount: firstFiniteCount(
        media.video_play_count,
        media.play_count,
        media.video_view_count,
        media.view_count,
      ),
      // Like / comment counts: prefer V1 plain fields, then fall back
      // to the GraphQL edge wrappers. Looter2 normally returns V1 on
      // /user-feeds, but the V2 GraphQL fields may appear when the
      // provider falls back to /user-feeds2 internally. (Codex review
      // P2-3 — parity with the single-post mapper.)
      likeCount: firstFiniteCount(
        media.like_count,
        (media.edge_media_preview_like as Record<string, unknown> | undefined)?.count,
        (media.edge_liked_by as Record<string, unknown> | undefined)?.count,
      ),
      commentCount: firstFiniteCount(
        media.comment_count,
        (media.edge_media_to_parent_comment as Record<string, unknown> | undefined)?.count,
        (media.edge_media_preview_comment as Record<string, unknown> | undefined)?.count,
        (media.edge_media_to_comment as Record<string, unknown> | undefined)?.count,
      ),
      postedAt,
    });

    if (videos.length >= limit) break;
  }

  if (cutoffSkipCount > 0) {
    console.log(
      `[IG Inspiration] @${cleanUsername}: incremental-sync filter ` +
        `(known + > ${incremental?.cutoffDays ?? DEFAULT_CUTOFF_DAYS}d) — ` +
        `skipped upserting ${cutoffSkipCount} stable item(s); ${videos.length} to upsert`,
    );
  }
  console.log(`[IG Inspiration] ${videos.length} videos (of ${rawPosts.length} posts) for @${cleanUsername}`);
  return { videos, cutoffApplied: cutoffSkipCount > 0 };
}

/**
 * Extract the author's human-readable name from ONE looter2 FEED item, or
 * `null` when the payload carries none.
 *
 * Reads `owner` and `user`, in that order, because IG ships the same user
 * object under two different keys depending on which shape the endpoint
 * returned — `owner` on the GraphQL media node (VERIFIED live 2026-07-26 by
 * PR #1124's `/post` probe, see {@link extractLooter2Owner}), `user` on the
 * V1 item shape `/user-feeds` returns (the same `{ pk, username, full_name,
 * profile_pic_url }` user object `lib/scrape/looter2.ts`'s `searchUsers`
 * parses from its own live-verified FLAT response). The field NAME inside
 * that object — `full_name` — is identical in both and is confirmed by both
 * call sites.
 *
 * HONEST LIMIT: whether a `/user-feeds` ITEM embeds its user object at all
 * was not re-probed for this change — doing so costs a billed RapidAPI call
 * and this task was read-only against production. The failure mode if it
 * does not is precisely nothing: no `owner`/`user` key means `null` means no
 * `displayName` write, exactly the status quo. Nothing regresses on a miss;
 * the win only materializes on a hit.
 *
 * `expectedHandle` is the creator we scraped, used to reject the very common
 * echo (`full_name` set to the handle itself) via the shared
 * `extractProviderDisplayName` rule — the SAME guard the profile-endpoint
 * path applies, so a name can never mean two different things depending on
 * which call produced it.
 */
export function extractFeedAuthorDisplayName(
  media: Record<string, unknown>,
  expectedHandle: string,
): string | null {
  for (const key of ["owner", "user"] as const) {
    const raw = media[key];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const name = extractProviderDisplayName(
      (raw as Record<string, unknown>).full_name,
      expectedHandle,
    );
    if (name) return name;
  }
  return null;
}

/**
 * A recovered Instagram post's real author, mapped from looter2 `/post`'s
 * `owner` object. See {@link extractLooter2Owner} for the guarded extraction.
 */
export interface RapidApiOwner {
  username: string;
  fullName: string | null;
  profilePicUrl: string | null;
  platformUserId: string | null;
}

/**
 * Extract the real author out of a looter2 `/post?url=` payload's `owner`
 * object, or `null` when it can't be recovered.
 *
 * Verified live (2026-07-26 probe against
 * https://www.instagram.com/reel/DZMQVoIOQl9/): `owner` carries `username`,
 * `full_name`, `id`, `profile_pic_url`, `is_private`, `is_verified`,
 * `edge_followed_by` — but `edge_followed_by.count` was `null` on that
 * probe, so this deliberately does NOT surface a follower count; callers
 * must not try to populate one from this source.
 *
 * Guards every field: `owner` may be absent or not an object, and
 * `username` may be an empty/whitespace string — either case is treated as
 * "no author recoverable" (`null`), never a garbage/blank handle. Used by
 * both {@link fetchInstagramPostViaRapidApi} (the single-video-metadata
 * path — see lib/scrape/fetch-single-video.ts) and the `ref:` placeholder
 * repair script (scripts/repair-ref-placeholder-creators.ts), which spends
 * this SAME endpoint's owner to resolve an orphan stub to a real handle.
 */
export function extractLooter2Owner(
  media: Record<string, unknown>,
): RapidApiOwner | null {
  const raw = media.owner;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const owner = raw as Record<string, unknown>;

  const username = typeof owner.username === "string" ? owner.username.trim() : "";
  if (!username) return null;

  const fullName =
    typeof owner.full_name === "string" && owner.full_name.trim()
      ? owner.full_name.trim()
      : null;
  const profilePicUrl =
    typeof owner.profile_pic_url === "string" && owner.profile_pic_url.trim()
      ? owner.profile_pic_url.trim()
      : null;
  const rawId = owner.id;
  const platformUserId =
    typeof rawId === "string" && rawId.trim()
      ? rawId.trim()
      : typeof rawId === "number" && Number.isFinite(rawId)
        ? String(rawId)
        : null;

  return { username, fullName, profilePicUrl, platformUserId };
}

/** Result shape for a single Instagram post fetched via RapidAPI. */
export interface RapidApiSinglePostResult {
  platformVideoId: string | null;
  caption: string | null;
  thumbnailUrl: string | null;
  /** Direct CDN video URL (video_versions[0].url / video_url), when present. */
  mediaUrl: string | null;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: Date | null;
  /** The post's real author, when recoverable — see {@link extractLooter2Owner}. */
  owner: RapidApiOwner | null;
}

/**
 * Derive the RapidAPI `type` param from a pasted IG URL.
 *
 *   - `/reel/...` or `/reels/...`     → "reel"
 *   - `/p/...` (regular feed post)    → "post"
 *   - `/tv/...` (IGTV — long video)   → "post" (treated as a post by IG today)
 *
 * Falls back to "reel" when the URL doesn't match — that's the more
 * permissive option and matches the example-video paths we care about most.
 */
function inferInstagramMediaType(input: string): "reel" | "post" {
  // Bare shortcode (no slash) — caller can't disambiguate; default to reel.
  if (!input.includes("/")) return "reel";
  if (/\/reels?\//i.test(input)) return "reel";
  if (/\/(p|tv)\//i.test(input)) return "post";
  return "reel";
}

/**
 * Fetch a single Instagram post / reel by URL via the
 * `instagram-looter2` RapidAPI provider (`GET /post?url=…`).
 *
 * Looter2 returns IG's GraphQL-shape media node wrapped under `body`;
 * {@link fetchLooter2Post} strips the envelope and returns the raw media
 * object (or null on failure). The mapper below handles both the
 * GraphQL shape (`edge_media_to_parent_comment.count`,
 * `edge_media_preview_like.count`, `video_view_count`, `display_url`) and
 * the V1 shape (`like_count`, `comment_count`, `play_count`,
 * `image_versions2.candidates[0].url`) so the helper is robust to looter2
 * deployment differences (the provider serves V1 on some endpoints and
 * GraphQL on others depending on the IG account type).
 *
 * Returns `null` when:
 *   - `RAPIDAPI_KEY` is not configured (caller should fall back)
 *   - Looter2 returns an error envelope, empty body, or a non-2xx status
 *   - The body has no usable signals (see "No usable fields" guard below)
 *
 * Throws only for unexpected runtime errors. All "soft" failures resolve
 * to `null` so the caller can run the oEmbed / yt-dlp fallback chain
 * without an extra try/catch.
 *
 * @param postUrlOrShortcode  A full IG post URL. (Pre-migration this
 *                            helper also accepted bare shortcodes via
 *                            looter2's url=… param — but looter2 strictly
 *                            requires a URL, so the caller in
 *                            fetch-single-video.ts always passes the full
 *                            normalized URL. The arg name preserves the
 *                            previous public signature.)
 * @param options.tier        Looter2 budget tier (PR-A item 5) — defaults to
 *                             "interactive" (the gate's own default) so
 *                             user-triggered callers are unaffected. Cron/
 *                             bulk callers must pass "bulk" explicitly.
 */
export async function fetchInstagramPostViaRapidApi(
  postUrlOrShortcode: string,
  options: { tier?: Looter2Tier } = {},
): Promise<RapidApiSinglePostResult | null> {
  if (!process.env.RAPIDAPI_KEY) {
    // INFO-level so operators can grep production logs and immediately see
    // the missing-env-var case — previously this branch returned null silently
    // and the caller wrapped it as a generic "rapidapi returned no data"
    // error which was indistinguishable from an empty-payload response.
    console.warn(
      `[IG Single] RAPIDAPI_KEY not set — skipping RapidAPI (${postUrlOrShortcode})`,
    );
    return null;
  }

  const media = await fetchLooter2Post(
    looter2PostUrlFor(postUrlOrShortcode),
    { tier: options.tier },
  );
  if (!media) {
    // fetchLooter2Post already logged a structured bail= reason; return
    // null so the caller falls through to oEmbed / yt-dlp.
    return null;
  }

  const mapped = mapLooter2PostPayload(media, postUrlOrShortcode);
  return mapped.kind === "ok" ? mapped.result : null;
}

/**
 * Discriminated outcome of a single-post fetch — the same lookup
 * {@link fetchInstagramPostViaRapidApi} makes, WITHOUT the final collapse to
 * `null`.
 *
 * Exists because that collapse is lossy in a way that reaches the end user.
 * `fetchInstagramPostViaRapidApi` returns the same `null` for "Instagram says
 * this post is deleted", "the request timed out", and "the payload came back
 * empty" — three situations whose only honest user-facing advice is
 * mutually contradictory (paste a different link / try again / either). The
 * paste-a-reference flow (lib/scrape/fetch-single-video.ts) needs the
 * distinction to write an honest message; nothing else does, which is exactly
 * why this is a SECOND function rather than a widened return type on the
 * first — the existing helper's ~8 callers keep their null contract untouched.
 *
 * Note the two failure kinds that are NOT here: a provider 402 / 429 and a
 * budget denial THROW (see {@link classifyLooter2PostFetch}), because they say
 * nothing about the post at all.
 */
export type InstagramSinglePostOutcome =
  | { kind: "ok"; result: RapidApiSinglePostResult }
  /** Instagram's own `{ status: false }` envelope — deleted / private / age-gated. */
  | { kind: "confirmed-gone"; detail: string }
  /** The lookup returned a body, but it carried no field worth keeping. */
  | { kind: "no-usable-fields"; detail: string }
  /** Timeout, 5xx, empty payload, missing key, open breaker — cause unknown. */
  | { kind: "indeterminate"; detail: string };

/**
 * Looter2 only accepts full URLs on /post. If the caller passed a bare
 * shortcode (the pre-migration helper supported this), reconstruct a
 * canonical URL using the inferred type — keeps the public signature
 * backward-compatible.
 */
function looter2PostUrlFor(postUrlOrShortcode: string): string {
  const mediaType = inferInstagramMediaType(postUrlOrShortcode);
  console.log(
    `[IG Single] Fetching ${mediaType} via RapidAPI (looter2): ${postUrlOrShortcode}`,
  );
  return postUrlOrShortcode.includes("/")
    ? postUrlOrShortcode
    : `https://www.instagram.com/${mediaType === "post" ? "p" : "reel"}/${postUrlOrShortcode}/`;
}

/**
 * Same single-post lookup as {@link fetchInstagramPostViaRapidApi}, preserving
 * WHY it failed. One network call, identical cost and identical budget tier.
 *
 * Propagates {@link Looter2BudgetExhaustedError},
 * {@link Looter2PaymentRequiredError} and {@link Looter2RateLimitError}
 * un-wrapped — see classifyLooter2PostFetch's doc.
 */
export async function fetchInstagramPostViaRapidApiDetailed(
  postUrlOrShortcode: string,
  options: { tier?: Looter2Tier } = {},
): Promise<InstagramSinglePostOutcome> {
  if (!process.env.RAPIDAPI_KEY) {
    console.warn(
      `[IG Single] RAPIDAPI_KEY not set — skipping RapidAPI (${postUrlOrShortcode})`,
    );
    return { kind: "indeterminate", detail: "no-api-key" };
  }

  const outcome = await classifyLooter2PostFetch(
    looter2PostUrlFor(postUrlOrShortcode),
    { tier: options.tier },
  );
  if (outcome.kind !== "ok") return outcome;
  return mapLooter2PostPayload(outcome.payload, postUrlOrShortcode);
}

/**
 * Map a raw looter2 `/post` body into {@link RapidApiSinglePostResult}.
 *
 * PURE (aside from diagnostic logging) and shared by both fetchers above, so
 * the null-contract helper and the detail-preserving one can never drift on
 * field-fallback order or on what counts as a usable payload.
 */
function mapLooter2PostPayload(
  media: Record<string, unknown>,
  postUrlOrShortcode: string,
): Extract<
  InstagramSinglePostOutcome,
  { kind: "ok" } | { kind: "no-usable-fields" } | { kind: "indeterminate" }
> {
  // Below is the mapper that converts the looter2 body into the public
  // RapidApiSinglePostResult shape. Diagnostic logging mirrors the
  // pre-migration helper so existing log queries (`[IG Single] RapidAPI
  // response status=` / `bail=…`) still match.
  console.log(
    `[IG Single] RapidAPI response status=200 ` +
      `topLevelKeys=[${Object.keys(media).slice(0, 16).join(",")}] ` +
      `for ${postUrlOrShortcode}`,
  );

  // Surface API-level errors that ended up inside the body envelope.
  // Cap the message length so a verbose upstream error doesn't pollute
  // log aggregators. (Codex round-2 P2.)
  if (typeof media.error === "string" || typeof media.message === "string") {
    const rawErr = (media.error as string) ?? (media.message as string);
    const apiErr =
      rawErr.length > 200
        ? `${rawErr.slice(0, 200)}…[${rawErr.length - 200} chars elided]`
        : rawErr;
    console.warn(
      `[IG Single] RapidAPI bail=error-payload (${apiErr}) for ${postUrlOrShortcode}`,
    );
    return { kind: "indeterminate", detail: `error-payload:${apiErr}` };
  }

  // Numeric IG media id (`pk` / `id`) is the strong signal — the shortcode /
  // `code` is only the URL slug, which we already know from the request,
  // so it's tracked separately and is NOT enough on its own to call this
  // a successful fetch (see the guard below).
  // Same `igMediaIdOf` the bulk-feed mapper uses, so a post fetched through
  // the single-post endpoint keys identically to one fetched through
  // /user-feeds — including the float64-safe parse and the `_<ownerId>` strip.
  const strongVideoId = igMediaIdOf(media);
  const weakVideoId =
    typeof media.shortcode === "string"
      ? media.shortcode
      : typeof media.code === "string"
        ? media.code
        : null;
  const platformVideoId = strongVideoId ?? weakVideoId;

  const captionEdges = (media.edge_media_to_caption as Record<string, unknown> | undefined)
    ?.edges as Array<Record<string, unknown>> | undefined;
  const captionNode = captionEdges?.[0]?.node as Record<string, unknown> | undefined;
  const caption =
    (typeof (media.caption as Record<string, unknown> | undefined)?.text === "string"
      ? ((media.caption as Record<string, unknown>).text as string)
      : null) ??
    (typeof media.caption === "string" ? media.caption : null) ??
    (typeof captionNode?.text === "string" ? (captionNode.text as string) : null);

  const imageCandidates = (media.image_versions2 as Record<string, unknown> | undefined)
    ?.candidates as Array<Record<string, unknown>> | undefined;
  const thumbnailUrl =
    (typeof media.display_url === "string" ? media.display_url : null) ??
    (typeof media.thumbnail_url === "string" ? media.thumbnail_url : null) ??
    (typeof imageCandidates?.[0]?.url === "string" ? (imageCandidates[0].url as string) : null) ??
    (typeof media.thumbnail === "string" ? media.thumbnail : null) ??
    (typeof media.thumbnail_src === "string" ? media.thumbnail_src : null);

  // Direct CDN video URL — what Sapient can actually fetch + scan (the page
  // URL can't be fetched). video_versions is the V1 shape; video_url is GraphQL.
  const videoVersions = media.video_versions as Array<Record<string, unknown>> | undefined;
  const mediaUrl =
    (typeof videoVersions?.[0]?.url === "string" ? (videoVersions[0].url as string) : null) ??
    (typeof media.video_url === "string" ? (media.video_url as string) : null);

  // Pick the first finite candidate per count — same rationale as the
  // creator-posts mapper above. A bare `??` chain would stop at "N/A" /
  // "" and silently zero out a row that has a valid lower-priority count.
  //
  // Looter2's /post body is the IG GraphQL media node, so:
  //   - view count: `video_play_count` (Reels), `play_count` (V1 fallback),
  //                 `video_view_count` (legacy IGTV — typically null on
  //                 modern reels but kept as a last-ditch fallback), then
  //                 `view_count` (defensive).
  //   - likes: `edge_media_preview_like.count` (GraphQL) or
  //            `edge_liked_by.count` (GraphQL alt) or V1 `like_count`.
  //   - comments: `edge_media_to_parent_comment.count` is the canonical
  //               GraphQL field on /post (the parent-comment count is
  //               what IG displays). The legacy `edge_media_to_comment`
  //               was the V1 alias and is still kept for older payloads.
  const viewCount = firstFiniteCount(
    media.video_play_count,
    media.play_count,
    media.video_view_count,
    media.view_count,
  );
  const likeCount = firstFiniteCount(
    (media.edge_media_preview_like as Record<string, unknown> | undefined)?.count,
    (media.edge_liked_by as Record<string, unknown> | undefined)?.count,
    media.like_count,
  );
  const commentCount = firstFiniteCount(
    (media.edge_media_to_parent_comment as Record<string, unknown> | undefined)?.count,
    (media.edge_media_preview_comment as Record<string, unknown> | undefined)?.count,
    (media.edge_media_to_comment as Record<string, unknown> | undefined)?.count,
    media.comment_count,
  );

  // Timestamp handling — IG typically returns seconds-since-epoch (10 digits
  // for current dates), but some endpoints occasionally return milliseconds
  // (13 digits). Guard against NaN/Infinity and pick the right scale.
  const rawTakenAt = Number(media.taken_at_timestamp ?? media.taken_at ?? 0);
  let postedAt: Date | null = null;
  if (Number.isFinite(rawTakenAt) && rawTakenAt > 0) {
    // > 10^12 means it's already in milliseconds; otherwise multiply by 1000.
    const ms = rawTakenAt > 1e12 ? rawTakenAt : rawTakenAt * 1000;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) {
      postedAt = d;
    }
  }

  // ── "No usable fields" guard (loosened) ─────────────────────────────────
  // Previously this required EVERY signal to be falsy before bailing, which
  // rejected perfectly valid reel payloads that just had no caption or no
  // like-count. The truly meaningful signals are:
  //   - a STRONG numeric media id (pk/id — the only id type IG uses for
  //     dedupe across endpoints), OR
  //   - a thumbnail (the field the example-video UI strictly needs), OR
  //   - any non-zero count or a valid postedAt (real engagement / metadata),
  //   - or a caption.
  // We deliberately do NOT count a bare `shortcode`/`code` as a usable
  // signal — that's just the URL slug we sent in, so the API echoing it
  // back doesn't prove the lookup succeeded.
  //
  // Both the structured `bail=no-usable-fields` tag (for log grepping)
  // and the legacy "no usable fields" phrase are present so older log
  // queries / tests keep working.
  const hasUsableSignal =
    Boolean(strongVideoId) ||
    Boolean(thumbnailUrl) ||
    viewCount > 0 ||
    likeCount > 0 ||
    commentCount > 0 ||
    postedAt !== null ||
    Boolean(caption);

  if (!hasUsableSignal) {
    const keys = Object.keys(media).slice(0, 12).join(",");
    console.warn(
      `[IG Single] RapidAPI bail=no-usable-fields — payload had no usable fields ` +
        `(keys=[${keys}]) for ${postUrlOrShortcode}`,
    );
    return { kind: "no-usable-fields", detail: `keys=[${keys}]` };
  }

  return {
    kind: "ok",
    result: {
      platformVideoId,
      caption: caption ?? null,
      thumbnailUrl: thumbnailUrl ?? null,
      mediaUrl: mediaUrl ?? null,
      viewCount,
      likeCount,
      commentCount,
      postedAt,
      owner: extractLooter2Owner(media),
    },
  };
}

/**
 * Fetch the recent posts/reels for a given Instagram creator handle via
 * the `instagram-looter2` RapidAPI provider.
 *
 * This is the same endpoint and shape as {@link scrapeInstagramViaRapidApi},
 * exposed under a more descriptive name to match the single-post helper
 * naming convention ({@link fetchInstagramPostViaRapidApi}). Use this name
 * for new code; the alias is the primary export.
 *
 * Throws when `RAPIDAPI_KEY` is not configured so callers can fall back.
 *
 * @param handle      - The IG username (with or without `@`)
 * @param limit       - Max number of videos to return (default 50, capped at 50 by upstream API)
 * @param incremental - When provided, applies the incremental-sync cutoff
 *                      (skips upserting posts that are BOTH > 30d old AND
 *                      already in our DB). See {@link IncrementalSyncOptions}.
 */
export async function fetchInstagramCreatorPostsViaRapidApi(
  handle: string,
  limit = 50,
  incremental?: IncrementalSyncOptions,
): Promise<InspirationVideoData[]> {
  return scrapeInstagramViaRapidApi(handle, limit, incremental);
}

/**
 * Same as {@link fetchInstagramCreatorPostsViaRapidApi} but returns the
 * tagged {@link ScrapeIgRapidApiResult} so callers can distinguish
 * "cutoff fired, no new content" from "scrape failed / 0 posts".
 */
export async function fetchInstagramCreatorPostsViaRapidApiWithCutoff(
  handle: string,
  limit = 50,
  incremental?: IncrementalSyncOptions,
  /**
   * Looter2 daily-budget priority tier — threaded through to
   * {@link scrapeInstagramViaRapidApiWithCutoff}. Defaults to "interactive"
   * so existing (user-triggered) callers are unaffected; cron/bulk callers
   * MUST pass "bulk" to defer at the 80% daily ceiling. See
   * lib/scrape/looter2-budget.ts.
   */
  tier: Looter2Tier = "interactive",
): Promise<ScrapeIgRapidApiResult> {
  return scrapeInstagramViaRapidApiWithCutoff(handle, limit, incremental, tier);
}
