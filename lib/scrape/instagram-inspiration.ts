/**
 * Fetch public Instagram profile videos.
 *
 * Priority order:
 *  1. Free web API (rate-limited, needs proxy for reliability)
 *  2. RapidAPI Instagram Scraper (paid fallback — instagram-scraper-stable-api)
 *  3. Graph API business_discovery (only works for business/creator accounts)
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
 * Uses instagram-scraper-stable-api.p.rapidapi.com (POST endpoint).
 *
 * Optional `incremental` options enable the 30-day / already-known cutoff
 * — see {@link IncrementalSyncOptions} for the rule. When set, posts that
 * are BOTH older than the cutoff AND in `knownPlatformPostIds` are
 * dropped from the response so the caller's upsert loop is shorter. The
 * upstream IG RapidAPI endpoint is single-shot (no cursor), so this
 * function trims the response post-fetch rather than skipping pages.
 *
 * For the legacy public API (returns just the videos array), use this
 * function directly. To distinguish "empty because cutoff fired" from
 * "empty because the scrape failed", call
 * {@link scrapeInstagramViaRapidApiWithCutoff} instead — its result
 * exposes a `cutoffApplied` flag.
 */
export async function scrapeInstagramViaRapidApi(
  targetUsername: string,
  limit = 50,
  incremental?: IncrementalSyncOptions,
): Promise<InspirationVideoData[]> {
  const result = await scrapeInstagramViaRapidApiWithCutoff(
    targetUsername,
    limit,
    incremental,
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
): Promise<ScrapeIgRapidApiResult> {
  const rapidApiKey = process.env.RAPIDAPI_KEY;
  if (!rapidApiKey) {
    throw new Error("No RAPIDAPI_KEY configured for Instagram fallback scraping.");
  }

  const cleanUsername = targetUsername.replace(/^@/, "");
  console.log(`[IG Inspiration] Scraping @${cleanUsername} via RapidAPI (stable-api)`);

  // Use posts endpoint (includes captions) instead of reels endpoint (no captions)
  const form = new URLSearchParams();
  form.append("username_or_url", cleanUsername);
  form.append("amount", String(Math.min(limit, 50)));

  const res = await axios.post(
    "https://instagram-scraper-stable-api.p.rapidapi.com/get_ig_user_posts.php",
    form.toString(),
    {
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-RapidAPI-Key": rapidApiKey,
        "X-RapidAPI-Host": "instagram-scraper-stable-api.p.rapidapi.com",
      },
      timeout: 30_000,
      ...getProxyConfig(),
    }
  );

  const rawPosts: any[] =
    res.data?.posts ??
    res.data?.data?.posts ??
    res.data?.data ??
    res.data?.items ??
    [];

  if (rawPosts.length === 0) {
    console.warn(`[IG Inspiration] RapidAPI returned 0 posts for @${cleanUsername}`);
    return { videos: [], cutoffApplied: false };
  }

  console.log(`[IG Inspiration] RapidAPI returned ${rawPosts.length} posts for @${cleanUsername}`);

  // Incremental-sync cutoff precomputed once per scrape — when supplied,
  // a post that is BOTH older than `cutoffDays` AND already in our DB is
  // SKIPPED (not upserted). See lib/scrape/incremental-sync.ts for the rule.
  //
  // We do NOT break the loop on the first cutoff hit even though the
  // upstream API typically returns newest-first: the `get_ig_user_posts`
  // RapidAPI endpoint doesn't promise strict ordering and a recent post
  // could appear after a known-old one in the same response. Since the
  // full response is already in hand from a single POST, filter-only is
  // strictly safer than break-on-first-hit and costs nothing — same
  // approach the PFM walker uses. (codex round-2 P1.)
  const cutoffEnabled = incremental !== undefined;
  const knownIds = incremental?.knownPlatformPostIds ?? new Set<string>();
  const cutoffBoundary = cutoffEnabled
    ? cutoffDateFor(incremental?.cutoffDays ?? DEFAULT_CUTOFF_DAYS)
    : null;
  let cutoffSkipCount = 0;

  // Filter to video content only (media_type 2 = video/reel) and map
  const videos: InspirationVideoData[] = [];
  for (const post of rawPosts) {
    const media = post?.node ?? post;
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
    const rawTakenAt = Number(media.taken_at ?? media.taken_at_timestamp ?? 0);
    let postedAt = new Date();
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
        media.view_count,
      ),
      likeCount: toFiniteCount(media.like_count),
      commentCount: toFiniteCount(media.comment_count),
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
 * Fetch a single Instagram post / reel by URL or shortcode via the same
 * RapidAPI provider (instagram-scraper-stable-api) the trend-ingest pipeline
 * uses for user-posts. The `get_media_data.php` endpoint accepts either a
 * full IG post URL or the shortcode and returns IG's GraphQL media node.
 *
 * The `type` query param is derived from the URL path (`/reel/` vs `/p/` /
 * `/tv/`) so regular IG feed posts aren't queried as reels.
 *
 * Returns `null` when:
 *   - `RAPIDAPI_KEY` is not configured (caller should fall back)
 *   - The API returns an error payload, empty body, or a non-2xx status
 *
 * Throws only for unexpected runtime errors (network exception with no
 * response). All "soft" failures resolve to `null` so the caller can run
 * the oEmbed / yt-dlp fallback chain without an extra try/catch.
 */
export async function fetchInstagramPostViaRapidApi(
  postUrlOrShortcode: string,
): Promise<RapidApiSinglePostResult | null> {
  const rapidApiKey = process.env.RAPIDAPI_KEY;
  if (!rapidApiKey) {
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
    `[IG Single] Fetching ${mediaType} via RapidAPI (stable-api): ${postUrlOrShortcode}`,
  );

  let res;
  try {
    res = await axios.get(
      "https://instagram-scraper-stable-api.p.rapidapi.com/get_media_data.php",
      {
        params: {
          reel_post_code_or_url: postUrlOrShortcode,
          type: mediaType,
        },
        headers: {
          "X-RapidAPI-Key": rapidApiKey,
          "X-RapidAPI-Host": "instagram-scraper-stable-api.p.rapidapi.com",
        },
        timeout: 30_000,
        ...getProxyConfig(),
      },
    );
  } catch (err) {
    const axErr = isAxiosError(err) ? err : null;
    const status = axErr?.response?.status;
    const message =
      axErr?.response?.data?.message ??
      (err instanceof Error ? err.message : String(err));
    console.warn(
      `[IG Single] RapidAPI request failed (status=${status ?? "n/a"}): ${message}`,
    );
    return null;
  }

  // ── Diagnostic logging ─────────────────────────────────────────────────
  // Surface the response shape at INFO level so future "rapidapi returned
  // no data" failures self-explain in production logs (no need to
  // re-instrument). We deliberately log the TOP-LEVEL KEYS only — never the
  // raw payload — because captions can contain PII and thumbnails are
  // signed URLs we don't want in log aggregators.
  const data: Record<string, unknown> = res.data ?? {};
  const topLevelKeys = Object.keys(data);
  console.log(
    `[IG Single] RapidAPI response status=${res.status ?? "n/a"} ` +
      `topLevelKeys=[${topLevelKeys.join(",") || "<empty>"}] ` +
      `for ${postUrlOrShortcode}`,
  );

  // The endpoint sometimes wraps the media in `data` / `items[0]`.
  const media: Record<string, unknown> = (
    (data.data as Record<string, unknown> | undefined) ??
    (Array.isArray(data.items) ? (data.items[0] as Record<string, unknown>) : undefined) ??
    data
  ) as Record<string, unknown>;

  if (!media || typeof media !== "object") {
    console.warn(
      `[IG Single] RapidAPI bail=empty-body (no media object) for ${postUrlOrShortcode}`,
    );
    return null;
  }

  // Surface API-level errors (rate limit, "media not found", etc.) as null.
  if (typeof media.error === "string" || typeof media.message === "string") {
    const apiErr = (media.error as string) ?? (media.message as string);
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

  // Pick the first finite candidate per count — same rationale as the
  // creator-posts mapper above. A bare `??` chain would stop at "N/A" /
  // "" and silently zero out a row that has a valid lower-priority count.
  const viewCount = firstFiniteCount(
    media.video_play_count,
    media.play_count,
    media.view_count,
  );
  const likeCount = firstFiniteCount(
    (media.edge_media_preview_like as Record<string, unknown> | undefined)?.count,
    (media.edge_liked_by as Record<string, unknown> | undefined)?.count,
    media.like_count,
  );
  const commentCount = firstFiniteCount(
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
    viewCount,
    likeCount,
    commentCount,
    postedAt,
  };
}

/**
 * Fetch the recent posts/reels for a given Instagram creator handle via
 * the `instagram-scraper-stable-api` RapidAPI provider.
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
