/**
 * Instagram Looter2 — discovery helpers.
 *
 * Provides search + hashtag-feed + music-feed helpers for the future
 * Inspiration v2 / discovery feature. These are NOT wired into any
 * route yet — the helpers exist so the discovery feature can pick them
 * up when activated.
 *
 * Wire shapes verified live (May 2026) — see
 * `scripts/probe-looter2-deep.ts` for the diagnostic that confirmed
 * them. All responses are FLAT (fields at top level, not nested under
 * `body`) — but {@link unwrapLooterResponse} in ./looter2.ts handles
 * both layouts for forward-compat.
 *
 * Endpoint inventory
 *   GET /search?query=<q>&select=users|hashtags|places   → discovery
 *   GET /tag-feeds?query=<hashtag>                       → hashtag posts
 *   GET /music?id=<audio_track_id>                       → sound-based feed
 *
 * Naming: helpers live in a separate file from the core fetchers so
 * the "feed scraping" hot path doesn't import discovery code that may
 * never run in production.
 */
import axios, { isAxiosError } from "axios";
import { LOOTER2_HOST, looter2RequestHeaders } from "./looter2";
import { Looter2BudgetExhaustedError } from "./looter2-budget";
// Same precision hazard as the core fetchers — hashtag/search payloads carry
// 19-digit media and user ids. See lib/scrape/lossless-json.ts.
import { LOSSLESS_JSON_TRANSFORM } from "./lossless-json";

const LOOTER2_BASE = `https://${LOOTER2_HOST}`;
const TIMEOUT_MS = 30_000;

/** Truncate any value for safe logging. */
function truncateForLog(value: unknown, maxLen = 200): string {
  if (value == null) return "";
  const s = typeof value === "string" ? value : JSON.stringify(value);
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen)}…[${s.length - maxLen} chars elided]`;
}

/**
 * Discovery headers — delegates to the shared looter2 chokepoint at tier
 * "bulk" (discovery is deferrable; it must never eat the interactive
 * headroom). This also routes discovery calls through capacity metering,
 * which the old module-local header builder skipped entirely.
 *
 * Throws {@link Looter2BudgetExhaustedError} when the bulk budget is spent
 * (callers propagate it) and a plain Error when RAPIDAPI_KEY is missing
 * (callers map that to their empty-result contract).
 */
async function looter2Headers(): Promise<Record<string, string>> {
  return looter2RequestHeaders("bulk");
}

/** Lightweight user summary from /search. */
export interface DiscoveredUser {
  pk: string;
  username: string;
  fullName: string | null;
  isVerified: boolean;
  profilePicUrl: string | null;
}

/** Lightweight hashtag summary from /search. */
export interface DiscoveredHashtag {
  id: string | null;
  name: string;
  mediaCount: number | null;
}

/** Lightweight media node from a hashtag feed. */
export interface DiscoveredHashtagMedia {
  platformVideoId: string;
  shortcode: string;
  isVideo: boolean;
  caption: string | null;
  thumbnailUrl: string | null;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: Date | null;
  ownerUsername: string | null;
}

/**
 * Search IG handles by free-text query.
 *
 * Wire shape (verified live, FLAT)
 *   { status: true, users: [{ position: number, user: {...} }] }
 *
 * Returns up to ~50 user matches per call. Pagination is not exposed
 * by the upstream endpoint.
 *
 * Returns an empty array on RAPIDAPI_KEY missing, network failure, or
 * empty result — callers should treat "no matches" as a valid signal
 * (the user typed a nonsense query) and NOT as an error.
 */
export async function searchUsers(query: string): Promise<DiscoveredUser[]> {
  let headers: Record<string, string>;
  try {
    headers = await looter2Headers();
  } catch (err) {
    if (err instanceof Looter2BudgetExhaustedError) throw err;
    console.warn(`[Looter2 /search users] RAPIDAPI_KEY not set — skipping`);
    return [];
  }

  let res;
  try {
    res = await axios.get<Record<string, unknown>>(`${LOOTER2_BASE}/search`, {
      params: { query, select: "users" },
      headers,
      timeout: TIMEOUT_MS,
      transformResponse: LOSSLESS_JSON_TRANSFORM,
    });
  } catch (err) {
    const axErr = isAxiosError(err) ? err : null;
    const status = axErr?.response?.status;
    const message = truncateForLog(
      axErr?.response?.data?.message ??
        (err instanceof Error ? err.message : String(err)),
    );
    console.warn(
      `[Looter2 /search users] failed (status=${status ?? "n/a"}): ${message} for query=${query}`,
    );
    return [];
  }

  const data = res.data ?? {};
  if (data.status === false) {
    console.warn(
      `[Looter2 /search users] returned status=false for query=${query}`,
    );
    return [];
  }

  // Live shape: { status, users: [{ position, user }], attempts }
  // Legacy shape: { body: { users: [...] } } — handled too.
  const usersRaw = (data.users ?? (data.body as Record<string, unknown> | undefined)?.users) as
    | Array<Record<string, unknown>>
    | undefined;
  if (!Array.isArray(usersRaw)) return [];

  const out: DiscoveredUser[] = [];
  for (const entry of usersRaw) {
    // /search wraps each user in { position, user }. Some responses
    // omit the wrapper and put the user fields at the top level —
    // accept both.
    const user = (entry?.user as Record<string, unknown> | undefined) ?? entry;
    if (!user || typeof user !== "object") continue;
    const pk =
      typeof user.pk === "string" || typeof user.pk === "number"
        ? String(user.pk)
        : typeof user.id === "string" || typeof user.id === "number"
          ? String(user.id)
          : null;
    const username = typeof user.username === "string" ? user.username : null;
    if (!pk || !username) continue;
    out.push({
      pk,
      username,
      fullName: typeof user.full_name === "string" ? user.full_name : null,
      isVerified: user.is_verified === true,
      profilePicUrl:
        typeof user.profile_pic_url === "string" ? user.profile_pic_url : null,
    });
  }
  return out;
}

/**
 * Search hashtags by free-text query.
 *
 * Wire shape (live FLAT):
 *   { status, hashtags: [{...}] }  // legacy variant
 *   { status, data: { hashtags: [...] } } // alt variant
 *
 * Returns hashtag metadata (name + media_count when available). Empty
 * array on failure / missing key.
 */
export async function searchHashtags(query: string): Promise<DiscoveredHashtag[]> {
  let headers: Record<string, string>;
  try {
    headers = await looter2Headers();
  } catch (err) {
    if (err instanceof Looter2BudgetExhaustedError) throw err;
    console.warn(`[Looter2 /search hashtags] RAPIDAPI_KEY not set — skipping`);
    return [];
  }

  let res;
  try {
    res = await axios.get<Record<string, unknown>>(`${LOOTER2_BASE}/search`, {
      params: { query, select: "hashtags" },
      headers,
      timeout: TIMEOUT_MS,
      transformResponse: LOSSLESS_JSON_TRANSFORM,
    });
  } catch (err) {
    const axErr = isAxiosError(err) ? err : null;
    const status = axErr?.response?.status;
    const message = truncateForLog(
      axErr?.response?.data?.message ??
        (err instanceof Error ? err.message : String(err)),
    );
    console.warn(
      `[Looter2 /search hashtags] failed (status=${status ?? "n/a"}): ${message} for query=${query}`,
    );
    return [];
  }

  const data = res.data ?? {};
  if (data.status === false) {
    console.warn(
      `[Looter2 /search hashtags] returned status=false for query=${query}`,
    );
    return [];
  }

  // Try the multiple shapes — provider responses for hashtag search
  // are less uniform than user search.
  const rawList = ((data.hashtags ??
    (data.data as Record<string, unknown> | undefined)?.hashtags ??
    (data.body as Record<string, unknown> | undefined)?.hashtags) as
    | Array<Record<string, unknown>>
    | undefined) ?? [];
  if (!Array.isArray(rawList)) return [];

  const out: DiscoveredHashtag[] = [];
  for (const entry of rawList) {
    const tag = (entry?.hashtag as Record<string, unknown> | undefined) ?? entry;
    if (!tag || typeof tag !== "object") continue;
    const name = typeof tag.name === "string" ? tag.name : null;
    if (!name) continue;
    const id =
      typeof tag.id === "string" || typeof tag.id === "number"
        ? String(tag.id)
        : null;
    const rawMediaCount = tag.media_count ?? tag.edge_hashtag_to_media_count;
    const mediaCount =
      typeof rawMediaCount === "number" && Number.isFinite(rawMediaCount)
        ? rawMediaCount
        : typeof rawMediaCount === "string" && /^\d+$/.test(rawMediaCount)
          ? Number(rawMediaCount)
          : null;
    out.push({ id, name, mediaCount });
  }
  return out;
}

/**
 * Fetch the recent + top posts for a given hashtag.
 *
 * Wire shape (verified live)
 *   { status, data: { hashtag: { id, name, edge_hashtag_to_media: { edges },
 *                                edge_hashtag_to_top_posts: { edges }, ... } } }
 *
 * Each edge node is the IG GraphQL media shape:
 *   { id, shortcode, is_video, video_view_count, edge_liked_by.count,
 *     edge_media_to_comment.count, taken_at_timestamp, display_url,
 *     thumbnail_src, owner: { username }, ... }
 *
 * Returns a flat list combining `edge_hashtag_to_media.edges` (recent) +
 * `edge_hashtag_to_top_posts.edges` (top posts), deduped by shortcode.
 * Empty array on failure.
 */
export async function fetchTagFeed(hashtag: string): Promise<DiscoveredHashtagMedia[]> {
  let headers: Record<string, string>;
  try {
    headers = await looter2Headers();
  } catch (err) {
    if (err instanceof Looter2BudgetExhaustedError) throw err;
    console.warn(`[Looter2 /tag-feeds] RAPIDAPI_KEY not set — skipping`);
    return [];
  }

  const cleanTag = hashtag.replace(/^#/, "").trim();
  if (!cleanTag) return [];

  let res;
  try {
    res = await axios.get<Record<string, unknown>>(`${LOOTER2_BASE}/tag-feeds`, {
      params: { query: cleanTag },
      headers,
      timeout: TIMEOUT_MS,
      transformResponse: LOSSLESS_JSON_TRANSFORM,
    });
  } catch (err) {
    const axErr = isAxiosError(err) ? err : null;
    const status = axErr?.response?.status;
    const message = truncateForLog(
      axErr?.response?.data?.message ??
        (err instanceof Error ? err.message : String(err)),
    );
    console.warn(
      `[Looter2 /tag-feeds] failed (status=${status ?? "n/a"}): ${message} for #${cleanTag}`,
    );
    return [];
  }

  const data = res.data ?? {};
  if (data.status === false) {
    console.warn(`[Looter2 /tag-feeds] returned status=false for #${cleanTag}`);
    return [];
  }

  // Hashtag is nested under data.hashtag (live) or body.hashtag (legacy).
  const wrapper = (data.data as Record<string, unknown> | undefined) ??
    (data.body as Record<string, unknown> | undefined) ?? {};
  const hashtagBlock = wrapper.hashtag as Record<string, unknown> | undefined;
  if (!hashtagBlock) return [];

  const collect = (edgesContainer: unknown): DiscoveredHashtagMedia[] => {
    const edges = (edgesContainer as { edges?: unknown })?.edges;
    if (!Array.isArray(edges)) return [];
    const out: DiscoveredHashtagMedia[] = [];
    for (const edge of edges) {
      const node = (edge as { node?: unknown })?.node as
        | Record<string, unknown>
        | undefined;
      if (!node) continue;
      const id =
        typeof node.id === "string" || typeof node.id === "number"
          ? String(node.id)
          : null;
      const shortcode = typeof node.shortcode === "string" ? node.shortcode : null;
      if (!id || !shortcode) continue;
      const captionEdges = (node.edge_media_to_caption as Record<string, unknown> | undefined)
        ?.edges as Array<{ node?: { text?: unknown } }> | undefined;
      const caption =
        typeof captionEdges?.[0]?.node?.text === "string"
          ? (captionEdges[0].node!.text as string)
          : null;
      const rawTakenAt = Number(node.taken_at_timestamp ?? 0);
      const postedAt =
        Number.isFinite(rawTakenAt) && rawTakenAt > 0
          ? new Date(rawTakenAt * 1000)
          : null;
      const owner = node.owner as Record<string, unknown> | undefined;
      out.push({
        platformVideoId: id,
        shortcode,
        isVideo: node.is_video === true,
        caption,
        thumbnailUrl:
          (typeof node.thumbnail_src === "string" ? node.thumbnail_src : null) ??
          (typeof node.display_url === "string" ? node.display_url : null),
        viewCount: (() => {
          const v = node.video_view_count;
          return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
        })(),
        likeCount: (() => {
          const v =
            (node.edge_liked_by as Record<string, unknown> | undefined)?.count ??
            (node.edge_media_preview_like as Record<string, unknown> | undefined)?.count;
          return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
        })(),
        commentCount: (() => {
          const v = (node.edge_media_to_comment as Record<string, unknown> | undefined)?.count;
          return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
        })(),
        postedAt,
        ownerUsername:
          owner && typeof owner.username === "string" ? owner.username : null,
      });
    }
    return out;
  };

  const recent = collect(hashtagBlock.edge_hashtag_to_media);
  const top = collect(hashtagBlock.edge_hashtag_to_top_posts);

  // Dedupe by shortcode — top posts often overlap with recent.
  const seen = new Set<string>();
  const merged: DiscoveredHashtagMedia[] = [];
  for (const item of [...top, ...recent]) {
    if (seen.has(item.shortcode)) continue;
    seen.add(item.shortcode);
    merged.push(item);
  }
  return merged;
}

/**
 * Fetch the recent posts for a given music/sound id (the "audio track"
 * IG uses for trending-sound surfaces). Useful for discovery of UGC
 * built around a viral sound.
 *
 * The wire shape is provider-dependent — the live endpoint sometimes
 * returns just `{ attempts }` (empty) for valid ids that have no posts.
 * Returns the raw payload as-is so the discovery caller can apply its
 * own field-mapping. Returns null on failure / missing key.
 */
export async function fetchMusicFeed(
  musicId: string,
): Promise<Record<string, unknown> | null> {
  let headers: Record<string, string>;
  try {
    headers = await looter2Headers();
  } catch (err) {
    if (err instanceof Looter2BudgetExhaustedError) throw err;
    console.warn(`[Looter2 /music] RAPIDAPI_KEY not set — skipping`);
    return null;
  }

  const trimmed = musicId.trim();
  if (!trimmed) return null;

  let res;
  try {
    res = await axios.get<Record<string, unknown>>(`${LOOTER2_BASE}/music`, {
      params: { id: trimmed },
      headers,
      timeout: TIMEOUT_MS,
      transformResponse: LOSSLESS_JSON_TRANSFORM,
    });
  } catch (err) {
    const axErr = isAxiosError(err) ? err : null;
    const status = axErr?.response?.status;
    const message = truncateForLog(
      axErr?.response?.data?.message ??
        (err instanceof Error ? err.message : String(err)),
    );
    console.warn(
      `[Looter2 /music] failed (status=${status ?? "n/a"}): ${message} for id=${trimmed}`,
    );
    return null;
  }

  const data = res.data ?? {};
  if (data.status === false) {
    console.warn(`[Looter2 /music] returned status=false for id=${trimmed}`);
    return null;
  }
  return data;
}
