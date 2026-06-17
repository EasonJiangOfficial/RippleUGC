/**
 * Fetch public Instagram profile videos.
 *
 * Priority order:
 *  1. Free web API (rate-limited, needs proxy for reliability)
 *  2. RapidAPI Instagram Scraper (paid fallback — instagram-looter2)
 *  3. Graph API business_discovery (only works for business/creator accounts)
 *
 * RapidAPI provider note
 * ──────────────────────
 * This module previously called `instagram-scraper-stable-api`. We migrated
 * to `instagram-looter2` (irrors-apis) in May 2026 for cheaper, more
 * consistent quotas. The looter2 contract is owned by `./looter2.ts`; the
 * helpers below are the public surface — they keep their original names
 * and types so callers (refresh-public-creator.ts, fetch-single-video.ts,
 * tests) don't need to change.
 *
 * Docs: https://developers.facebook.com/docs/instagram-api/guides/business-discovery
 */
import axios, { isAxiosError } from "axios";
import { getProxyConfig } from "./proxy";
import {
  cutoffDateFor,
  DEFAULT_CUTOFF_DAYS,
  shouldStopAtPost,
  type IncrementalSyncOptions,
} from "./incremental-sync";
import {
  fetchLooter2Post,
  fetchLooter2Reels,
  fetchLooter2UserFeed,
  resolveInstagramUserId,
  isUserNotFoundMessage,
} from "./looter2";
import {
  Looter2BudgetExhaustedError,
  type Looter2Tier,
} from "./looter2-budget";

const GRAPH = "https://graph.instagram.com/v25.0";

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

const MEDIA_FIELDS = [
  "id",
  "caption",
  "media_type",
  "media_url",
  "thumbnail_url",
  "timestamp",
  "like_count",
  "comments_count",
  "permalink",
].join(",");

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
 * Scrape Instagram videos using Instagram's public web API.
 * Free, no API key needed. Works for public profiles.
 * Falls back to RapidAPI if this fails (e.g., rate limited).
 */
const USER_AGENTS = [
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1",
  "Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Mobile Safari/537.36",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0.6099.119 Mobile/15E148 Safari/604.1",
];

/**
 * Two-stage IG free web scraper:
 *   1. /api/v1/users/web_profile_info — gets user_id, first ~12 posts, +
 *      the GraphQL pagination cursor (`end_cursor`).
 *   2. /graphql/query — paginates from that cursor up to `limit` posts.
 *      The GraphQL endpoint is the same one IG's own profile page uses
 *      for "load more" — public, unauthenticated, but query_hash drifts
 *      every few months and has to be updated when it does.
 *
 * Stage 1 is unavoidable (we need user_id and the first cursor). Stage 2
 * is best-effort — if it fails we fall back to stage 1's posts.
 */
export async function scrapeInstagramViaWebApi(
  targetUsername: string,
  limit = 50,
): Promise<InspirationVideoData[]> {
  const cleanUsername = targetUsername.replace(/^@/, "");
  console.log(`[IG Inspiration] Scraping @${cleanUsername} via web API (free)`);

  const maxRetries = 2;
  let lastErr: Error | null = null;
  let userId: string | null = null;
  let stage1Videos: InspirationVideoData[] = [];
  let endCursor: string | null = null;
  let hasNextPage = false;

  // Stage 1: profile info + first page of posts
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) {
      const delay = 3000 + Math.random() * 5000;
      console.log(`[IG Inspiration] Retry ${attempt}/${maxRetries} after ${(delay / 1000).toFixed(1)}s...`);
      await new Promise((r) => setTimeout(r, delay));
    }

    try {
      const ua = USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
      const res = await axios.get(
        `https://www.instagram.com/api/v1/users/web_profile_info/?username=${cleanUsername}`,
        {
          headers: {
            "User-Agent": ua,
            "X-IG-App-ID": process.env.IG_WEB_APP_ID ?? "936619743392459",
          },
          timeout: 15_000,
          ...getProxyConfig(),
        },
      );

      const user = res.data?.data?.user;
      if (!user) throw new Error(`User @${cleanUsername} not found or profile is private`);

      userId = String(user.id ?? user.pk ?? "");
      const parsed = parseWebApiResponse(user, cleanUsername);
      stage1Videos = parsed.videos;
      endCursor = parsed.endCursor;
      hasNextPage = parsed.hasNextPage;
      lastErr = null;
      break;
    } catch (err: unknown) {
      lastErr = err instanceof Error ? err : new Error(String(err));
      if (!isAxiosError(err) || err.response?.status !== 429) throw lastErr;
      console.warn(`[IG Inspiration] 429 rate limited for @${cleanUsername}`);
    }
  }

  if (lastErr) throw lastErr;

  // Stage 2: paginate via GraphQL endpoint from where stage 1 left off.
  if (userId && hasNextPage && endCursor && stage1Videos.length < limit) {
    try {
      const more = await fetchUserFeedViaGraphql(
        userId,
        cleanUsername,
        endCursor,
        limit - stage1Videos.length,
      );
      const seen = new Set(stage1Videos.map((v) => v.platformVideoId));
      for (const v of more) {
        if (!seen.has(v.platformVideoId)) {
          stage1Videos.push(v);
          seen.add(v.platformVideoId);
        }
      }
      console.log(
        `[IG Inspiration] @${cleanUsername}: ${stage1Videos.length} total videos (stage 1 + stage 2 pagination)`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[IG Inspiration] Stage 2 pagination failed for @${cleanUsername}: ${msg} (returning ${stage1Videos.length} from stage 1)`);
    }
  }

  return stage1Videos.slice(0, limit);
}

/**
 * Candidate GraphQL query_hash values for the profile timeline endpoint.
 * IG rotates these every few months. We try in order — the first to
 * succeed (HTTP 200 with non-empty data) wins and is cached for the
 * remaining pages of this scrape.
 *
 * To find a fresh hash: open a public IG profile in a logged-out
 * browser → DevTools Network → click "More" on the grid → the
 * /graphql/query/ request URL contains the current query_hash.
 *
 * The env var IG_PROFILE_TIMELINE_QUERY_HASH (singular) takes priority
 * if set — that's the no-redeploy escape hatch.
 */
const PROFILE_TIMELINE_QUERY_HASHES: ReadonlyArray<string> = (() => {
  const override = process.env.IG_PROFILE_TIMELINE_QUERY_HASH?.trim();
  if (override) return [override];
  // Known historical hashes — try newest-first.
  return [
    "69cba40317214236af40e7efa697781d",
    "e769aa130647d2354c40ea6a439bfc08",
    "f045d723b6f7f8cc299d62b57abd500a",
    "bfa387b2992c3a52dcbe447467b4b771",
    "42323d64886122307be10013ad2dcc44",
    "8c2a529969ee035a5063f2fc8602a0fd",
  ];
})();

/**
 * Stage 2: paginate user timeline via the public GraphQL endpoint that
 * IG's own profile page uses for "load more". Same parser shape as
 * stage 1 since both use edge_owner_to_timeline_media.
 *
 * Tries each known query_hash until one succeeds. If they all 400/404,
 * stops and returns whatever was collected so far.
 */
async function fetchUserFeedViaGraphql(
  userId: string,
  username: string,
  startCursor: string,
  wantedCount: number,
): Promise<InspirationVideoData[]> {
  const MAX_PAGES = 5;
  const PAGE_SIZE = 12;
  const out: InspirationVideoData[] = [];
  let cursor: string | null = startCursor;
  let workingHash: string | null = null;

  for (let page = 0; page < MAX_PAGES && out.length < wantedCount && cursor; page++) {
    const ua = USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
    const variables = {
      id: userId,
      first: PAGE_SIZE,
      after: cursor,
    };

    // First page: try each candidate hash until one returns 200. After
    // that, reuse the working hash for subsequent pages of this scrape.
    const hashesToTry: ReadonlyArray<string> = workingHash
      ? [workingHash]
      : PROFILE_TIMELINE_QUERY_HASHES;

    interface GraphQlResponseData {
      data?: { user?: unknown };
    }
    let res: { data: GraphQlResponseData } | null = null;
    let lastErr: unknown = null;
    for (const hash of hashesToTry) {
      const url =
        `https://www.instagram.com/graphql/query/` +
        `?query_hash=${hash}` +
        `&variables=${encodeURIComponent(JSON.stringify(variables))}`;
      try {
        const r = await axios.get<GraphQlResponseData>(url, {
          headers: {
            "User-Agent": ua,
            "X-IG-App-ID": process.env.IG_WEB_APP_ID ?? "936619743392459",
            "X-Requested-With": "XMLHttpRequest",
            Accept: "*/*",
            Referer: `https://www.instagram.com/${username}/`,
          },
          timeout: 15_000,
          ...getProxyConfig(),
        });
        // Quick sanity check: response must contain the expected user.
        if (r.data?.data?.user) {
          workingHash = hash;
          res = { data: r.data };
          if (hashesToTry.length > 1) {
            console.log(
              `[IG Inspiration] Stage 2: GraphQL hash ${hash} working for @${username}`,
            );
          }
          break;
        }
        // Malformed-but-200: try the next candidate.
      } catch (err: unknown) {
        lastErr = err;
        continue;
      }
    }

    if (!res) {
      const msg = lastErr instanceof Error ? lastErr.message : String(lastErr ?? "no candidate hash worked");
      throw new Error(msg);
    }

    const user = res.data?.data?.user as Record<string, unknown> | undefined;
    const media = user?.edge_owner_to_timeline_media as Record<string, unknown> | undefined;
    const edges: unknown = media?.edges;
    if (!Array.isArray(edges) || edges.length === 0) break;

    for (const edge of edges) {
      if (typeof edge !== "object" || edge === null) continue;
      const node = (edge as { node?: unknown }).node;
      if (typeof node !== "object" || node === null) continue;
      const n = node as Record<string, unknown>;
      if (n.is_video !== true) continue;

      const id = String(n.id ?? "");
      if (!id) continue;
      const shortcode = typeof n.shortcode === "string" ? n.shortcode : id;

      const captionEdges = (n.edge_media_to_caption as Record<string, unknown> | undefined)
        ?.edges as Array<Record<string, unknown>> | undefined;
      const captionNode = captionEdges?.[0]?.node as Record<string, unknown> | undefined;
      const caption = typeof captionNode?.text === "string" ? captionNode.text : null;

      out.push({
        platformVideoId: id,
        caption,
        thumbnailUrl: (n.thumbnail_src as string | undefined) ?? (n.display_url as string | undefined) ?? null,
        mediaUrl: (n.video_url as string | undefined) ?? null,
        postUrl: `https://www.instagram.com/reel/${shortcode}/`,
        // IG Reels expose plays via `video_play_count` / `play_count` on the
        // GraphQL timeline node. `video_view_count` is the legacy IGTV field
        // and IG returns it as null for modern Reels — DB query confirmed
        // 100% of the IG zero-view rows on the Inspiration page came from
        // this mapper hitting that legacy null. Prefer Reel-play fields
        // first, fall back to legacy fields, then 0. `toFiniteCount` guards
        // against NaN-from-strings ("N/A") being persisted as 0s silently.
        viewCount: firstFiniteCount(
          n.video_play_count,
          n.play_count,
          n.video_view_count,
          n.view_count,
        ),
        likeCount: firstFiniteCount(
          (n.edge_liked_by as Record<string, unknown> | undefined)?.count,
          (n.edge_media_preview_like as Record<string, unknown> | undefined)?.count,
        ),
        commentCount: toFiniteCount(
          (n.edge_media_to_comment as Record<string, unknown> | undefined)?.count,
        ),
        postedAt: new Date((Number(n.taken_at_timestamp) ?? 0) * 1000),
      });
      if (out.length >= wantedCount) break;
    }

    const pageInfo = (media as Record<string, unknown> | undefined)?.page_info as
      | Record<string, unknown>
      | undefined;
    if (!pageInfo || pageInfo.has_next_page !== true) break;
    cursor = typeof pageInfo.end_cursor === "string" ? pageInfo.end_cursor : null;

    // Polite stagger between pages
    await new Promise((r) => setTimeout(r, 800 + Math.random() * 800));
  }

  console.log(`[IG Inspiration] Stage 2 fetched ${out.length} additional videos for @${username}`);
  return out;
}

interface ParsedStage1 {
  videos: InspirationVideoData[];
  endCursor: string | null;
  hasNextPage: boolean;
}

function parseWebApiResponse(user: any, cleanUsername: string): ParsedStage1 {
  const media = user.edge_owner_to_timeline_media;
  const edges = media?.edges ?? [];
  if (edges.length === 0) {
    console.warn(`[IG Inspiration] Web API returned 0 posts for @${cleanUsername}`);
    return { videos: [], endCursor: null, hasNextPage: false };
  }

  console.log(`[IG Inspiration] Web API returned ${edges.length} posts for @${cleanUsername}`);

  const videos: InspirationVideoData[] = [];
  for (const edge of edges) {
    const node = edge.node;
    if (!node.is_video) continue;

    videos.push({
      platformVideoId: String(node.id),
      caption: node.edge_media_to_caption?.edges?.[0]?.node?.text ?? null,
      thumbnailUrl: node.thumbnail_src ?? node.display_url ?? null,
      mediaUrl: node.video_url ?? null,
      postUrl: `https://www.instagram.com/reel/${node.shortcode}/`,
      // Same Reel play-vs-legacy field-order rationale as the GraphQL
      // pagination mapper above. This is stage-1 of the free-web scraper
      // (web_profile_info endpoint), which produces the FIRST ~12 posts
      // every IG creator refresh sees — getting this wrong leaves the
      // visible top-of-feed posts at viewCount=0.
      viewCount: firstFiniteCount(
        node.video_play_count,
        node.play_count,
        node.video_view_count,
        node.view_count,
      ),
      likeCount: firstFiniteCount(
        node.edge_liked_by?.count,
        node.edge_media_preview_like?.count,
      ),
      commentCount: toFiniteCount(node.edge_media_to_comment?.count),
      postedAt: new Date((Number(node.taken_at_timestamp) ?? 0) * 1000),
    });
  }

  const pageInfo = media?.page_info;
  const endCursor = typeof pageInfo?.end_cursor === "string" ? pageInfo.end_cursor : null;
  const hasNextPage = pageInfo?.has_next_page === true;

  console.log(`[IG Inspiration] ${videos.length} videos (of ${edges.length} posts) for @${cleanUsername}`);
  return { videos, endCursor, hasNextPage };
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
 * Scrape Instagram videos using RapidAPI as a fallback.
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
 * "scraper returned empty / failed". Used by the fallback chain in
 * `refreshPublicCreator` to avoid mis-classifying a successful incremental
 * sync with zero new posts as a scrape failure.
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
    throw new Error("No RAPIDAPI_KEY configured for Instagram fallback scraping.");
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
  try {
    reelItems = await pageThrough("/reels", fetchLooter2Reels, limit);
  } catch (err) {
    // Budget exhausted mid-scrape: /user-feeds would hit the same gate, so
    // continuing only burns a pointless check. Propagate the typed error
    // now (the creator re-syncs on the next tick / via fallback chains).
    if (err instanceof Looter2BudgetExhaustedError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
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
    const msg = err instanceof Error ? err.message : String(err);
    // /user-feeds is the primary path — if it fails AND /reels also
    // returned nothing, surface the error so the caller can fall
    // through to the Graph API scraper. If we have /reels data,
    // continue with what we have.
    if (reelItems.length === 0) {
      throw new Error(`Looter2 /user-feeds failed (and /reels empty): ${msg}`);
    }
    console.warn(
      `[IG Inspiration] /user-feeds failed for @${cleanUsername}, continuing with /reels-only (${reelItems.length} reels): ${msg}`,
    );
  }

  // Merge: /reels wins on conflict (authoritative view counts).
  // Index by platformVideoId (pk ?? id) so we dedupe across endpoints.
  const merged = new Map<string, Record<string, unknown>>();
  const idOf = (m: Record<string, unknown>): string | null => {
    const pk = m.pk ?? m.id;
    if (pk == null) return null;
    const s = String(pk);
    // Some IG ids include the user-id suffix ("3900557621921709539_787132").
    // Strip it so the same post matches across endpoints regardless of
    // whether the suffix is present.
    return s.split("_")[0];
  };
  for (const item of feedItems) {
    const k = idOf(item);
    if (k) merged.set(k, item);
  }
  for (const item of reelItems) {
    const k = idOf(item);
    if (k) merged.set(k, item); // overwrite — /reels wins
  }
  const rawPosts: Array<Record<string, unknown>> = Array.from(merged.values());

  if (rawPosts.length === 0) {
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
  const cutoffEnabled = incremental !== undefined;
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
    // strings. (Pre-existing mapper preferred numeric pk/id; we keep that
    // ordering so existing rows from prior RapidAPI scrapes stay stable.)
    const platformVideoId = String(media.pk ?? media.id ?? "");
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
        return `https://www.instagram.com/reel/${media.pk ?? media.id}/`;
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
 */
export async function fetchInstagramPostViaRapidApi(
  postUrlOrShortcode: string,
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

  const mediaType = inferInstagramMediaType(postUrlOrShortcode);
  console.log(
    `[IG Single] Fetching ${mediaType} via RapidAPI (looter2): ${postUrlOrShortcode}`,
  );

  // Looter2 only accepts full URLs on /post. If the caller passed a bare
  // shortcode (the pre-migration helper supported this), reconstruct a
  // canonical URL using the inferred type — keeps the public signature
  // backward-compatible.
  const postUrl = postUrlOrShortcode.includes("/")
    ? postUrlOrShortcode
    : `https://www.instagram.com/${mediaType === "post" ? "p" : "reel"}/${postUrlOrShortcode}/`;

  const media = await fetchLooter2Post(postUrl);
  if (!media) {
    // fetchLooter2Post already logged a structured bail= reason; return
    // null so the caller falls through to oEmbed / yt-dlp.
    return null;
  }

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
    return null;
  }

  // Numeric IG media id (`pk` / `id`) is the strong signal — the shortcode /
  // `code` is only the URL slug, which we already know from the request,
  // so it's tracked separately and is NOT enough on its own to call this
  // a successful fetch (see the guard below).
  const strongVideoId =
    typeof media.pk === "string" || typeof media.pk === "number"
      ? String(media.pk)
      : typeof media.id === "string" || typeof media.id === "number"
        ? String(media.id)
        : null;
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
    console.warn(
      `[IG Single] RapidAPI bail=no-usable-fields — payload had no usable fields ` +
        `(keys=[${Object.keys(media).slice(0, 12).join(",")}]) for ${postUrlOrShortcode}`,
    );
    return null;
  }

  return {
    platformVideoId,
    caption: caption ?? null,
    thumbnailUrl: thumbnailUrl ?? null,
    mediaUrl: mediaUrl ?? null,
    viewCount,
    likeCount,
    commentCount,
    postedAt,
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
): Promise<ScrapeIgRapidApiResult> {
  return scrapeInstagramViaRapidApiWithCutoff(handle, limit, incremental);
}

/**
 * Scrape public videos from an Instagram business/creator account.
 * Uses Graph API business_discovery with cursor-based pagination.
 *
 * @param targetUsername - The IG username to scrape
 * @param accessToken - A valid IG Graph API access token from a connected account
 * @param igUserId - The connected account's IG user ID (needed for business_discovery)
 * @param limit - Max videos to fetch (default 50, fetches in pages of 20)
 */
export async function scrapeInstagramInspiration(
  targetUsername: string,
  accessToken: string,
  igUserId: string,
  limit = 50
): Promise<InspirationVideoData[]> {
  const cleanUsername = targetUsername.replace(/^@/, "");
  console.log(`[IG Inspiration] Scraping @${cleanUsername} via business_discovery`);

  const videos: InspirationVideoData[] = [];
  let cursor: string | null = null;
  const pageSize = Math.min(limit, 50); // Graph API max per page
  let pagesRead = 0;
  const maxPages = 5; // safety cap: 5 pages × 50 = 250 videos max

  while (videos.length < limit && pagesRead < maxPages) {
    pagesRead++;

    const mediaQuery: string = cursor
      ? `media.limit(${pageSize}).after(${cursor}){${MEDIA_FIELDS}}`
      : `media.limit(${pageSize}){${MEDIA_FIELDS}}`;

    try {
      const res = await axios.get<any>(`${GRAPH}/${igUserId}`, {
        params: {
          fields: `business_discovery.fields(username,${mediaQuery})`,
          access_token: accessToken,
        },
        timeout: 15_000,
      });

      const mediaData: any = res.data?.business_discovery?.media;
      const items: any[] = mediaData?.data ?? [];

      if (items.length === 0) break;

      for (const item of items) {
        // Only include video/reel content
        if (item.media_type !== "VIDEO") continue;

        videos.push({
          platformVideoId: String(item.id),
          caption: item.caption ?? null,
          thumbnailUrl: item.thumbnail_url ?? item.media_url ?? null,
          mediaUrl: item.media_url ?? null,
          postUrl:
            item.permalink ?? `https://www.instagram.com/p/${item.id}/`,
          viewCount: 0, // business_discovery doesn't return view counts for others' posts
          likeCount: item.like_count ?? 0,
          commentCount: item.comments_count ?? 0,
          postedAt: new Date(item.timestamp),
        });
      }

      // Get next page cursor
      const nextCursor: string | undefined = mediaData?.paging?.cursors?.after;
      if (!nextCursor || nextCursor === cursor) break;
      cursor = nextCursor;
    } catch (err: unknown) {
      const axErr = isAxiosError(err) ? err : null;
      const status = axErr?.response?.status;
      const fbError = axErr?.response?.data?.error;

      if (status === 400) {
        const subcode = fbError?.error_subcode;
        const message = fbError?.message ?? "";

        // Common 400 errors with descriptive messages
        if (
          message.includes("not a Business") ||
          message.includes("not a business") ||
          subcode === 2207013
        ) {
          throw new Error(
            `@${cleanUsername} is a personal account. Instagram only allows scraping business/creator accounts.`
          );
        }
        if (
          message.includes("does not exist") ||
          message.includes("Invalid username")
        ) {
          throw new Error(
            `Instagram account @${cleanUsername} was not found. Check the username and try again.`
          );
        }
        // Token expired or invalid
        if (subcode === 463 || message.includes("expired")) {
          throw new Error(
            "Your connected Instagram account's access token has expired. Please reconnect your account."
          );
        }

        throw new Error(
          `Instagram API error for @${cleanUsername}: ${message || "Unknown error (400)"}. The account may be personal (not business/creator).`
        );
      }

      // Re-throw other errors
      throw err;
    }
  }

  console.log(
    `[IG Inspiration] Found ${videos.length} videos for @${cleanUsername} (${pagesRead} pages)`
  );
  return videos.slice(0, limit);
}
