/**
 * Fetch public Instagram profile videos.
 *
 * Priority order:
 *  1. Apify Instagram Scraper (most reliable, free tier covers ~3K scrapes/mo)
 *  2. Free web API (rate-limited, needs proxy for reliability)
 *  3. RapidAPI Instagram Scraper (paid fallback)
 *  4. Graph API business_discovery (only works for business/creator accounts)
 *
 * Docs: https://developers.facebook.com/docs/instagram-api/guides/business-discovery
 */
import axios, { isAxiosError } from "axios";
import { getProxyConfig } from "./proxy";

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
 *   1. /api/v1/users/web_profile_info — gets user_id and the first ~12 posts
 *   2. /api/v1/feed/user/{user_id} — paginates up to ~50 posts using max_id
 *
 * Stage 1 is unavoidable (we need the user_id). Stage 2 is best-effort —
 * if it fails we fall back to whatever stage 1 returned (the old behavior).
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
      stage1Videos = parseWebApiResponse(user, cleanUsername);
      lastErr = null;
      break;
    } catch (err: unknown) {
      lastErr = err instanceof Error ? err : new Error(String(err));
      if (!isAxiosError(err) || err.response?.status !== 429) throw lastErr;
      console.warn(`[IG Inspiration] 429 rate limited for @${cleanUsername}`);
    }
  }

  if (lastErr) throw lastErr;

  // Stage 2: paginate via the mobile feed endpoint up to `limit` videos
  if (userId && stage1Videos.length < limit) {
    try {
      const more = await fetchUserFeedPaginated(userId, cleanUsername, limit - stage1Videos.length);
      // Dedupe by platformVideoId (stage 1 + stage 2 may overlap on the most recent posts)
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
      // Stage 2 is best-effort — log and return whatever stage 1 gave us
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[IG Inspiration] Stage 2 pagination failed for @${cleanUsername}: ${msg} (returning ${stage1Videos.length} from stage 1)`);
    }
  }

  return stage1Videos.slice(0, limit);
}

/**
 * Stage 2: walk /api/v1/feed/user/{user_id} with max_id pagination.
 * Returns videos beyond the first page. Stops at `wantedCount` or when
 * the feed runs out / errors.
 */
async function fetchUserFeedPaginated(
  userId: string,
  username: string,
  wantedCount: number,
): Promise<InspirationVideoData[]> {
  const PAGE_SIZE = 12; // IG returns ~12 per page on this endpoint
  const MAX_PAGES = 5; // 5 × 12 = 60 max requests, gives us up to 50 with deduping
  const out: InspirationVideoData[] = [];
  let maxId: string | null = null;

  for (let page = 0; page < MAX_PAGES && out.length < wantedCount; page++) {
    const ua = USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
    const url = new URL(`https://www.instagram.com/api/v1/feed/user/${userId}/`);
    url.searchParams.set("count", String(PAGE_SIZE));
    if (maxId) url.searchParams.set("max_id", maxId);

    const res = await axios.get(url.toString(), {
      headers: {
        "User-Agent": ua,
        "X-IG-App-ID": process.env.IG_WEB_APP_ID ?? "936619743392459",
        Accept: "*/*",
      },
      timeout: 15_000,
      ...getProxyConfig(),
    });

    const items: unknown = res.data?.items;
    if (!Array.isArray(items) || items.length === 0) break;

    for (const item of items) {
      if (typeof item !== "object" || item === null) continue;
      const v = item as Record<string, unknown>;
      const isVideo = v.media_type === 2 || v.video_versions !== undefined;
      if (!isVideo) continue;

      const code = typeof v.code === "string" ? v.code : "";
      const id = String(v.id ?? v.pk ?? "");
      if (!id) continue;

      const caption = ((v.caption as Record<string, unknown> | null)?.text as string | undefined) ?? null;
      const imageVersions = v.image_versions2 as Record<string, unknown> | undefined;
      const candidates = (imageVersions?.candidates as Array<Record<string, unknown>> | undefined) ?? [];
      const thumbnailUrl = (candidates[0]?.url as string | undefined) ?? null;
      const videoVersions = v.video_versions as Array<Record<string, unknown>> | undefined;
      const mediaUrl = (videoVersions?.[0]?.url as string | undefined) ?? null;
      const takenAt = typeof v.taken_at === "number" ? v.taken_at : 0;

      out.push({
        platformVideoId: id,
        caption,
        thumbnailUrl,
        mediaUrl,
        postUrl: code ? `https://www.instagram.com/reel/${code}/` : `https://www.instagram.com/p/${id}/`,
        viewCount: Number(v.play_count ?? v.video_view_count ?? v.view_count ?? 0),
        likeCount: Number(v.like_count ?? 0),
        commentCount: Number(v.comment_count ?? 0),
        postedAt: new Date(takenAt * 1000),
      });
      if (out.length >= wantedCount) break;
    }

    const nextMaxId = res.data?.next_max_id;
    if (!nextMaxId || res.data?.more_available === false) break;
    maxId = String(nextMaxId);

    // Polite stagger between pages
    await new Promise((r) => setTimeout(r, 800 + Math.random() * 800));
  }

  console.log(`[IG Inspiration] Stage 2 fetched ${out.length} additional videos for @${username}`);
  return out;
}

function parseWebApiResponse(user: any, cleanUsername: string): InspirationVideoData[] {

  const edges = user.edge_owner_to_timeline_media?.edges ?? [];
  if (edges.length === 0) {
    console.warn(`[IG Inspiration] Web API returned 0 posts for @${cleanUsername}`);
    return [];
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
      viewCount: Number(node.video_view_count ?? 0),
      likeCount: Number(node.edge_liked_by?.count ?? node.edge_media_preview_like?.count ?? 0),
      commentCount: Number(node.edge_media_to_comment?.count ?? 0),
      postedAt: new Date((Number(node.taken_at_timestamp) ?? 0) * 1000),
    });
  }

  console.log(`[IG Inspiration] ${videos.length} videos (of ${edges.length} posts) for @${cleanUsername}`);
  return videos;
}

/**
 * Scrape Instagram videos using RapidAPI as a fallback.
 * Uses instagram-scraper-stable-api.p.rapidapi.com (POST endpoint).
 */
export async function scrapeInstagramViaRapidApi(
  targetUsername: string,
  limit = 50
): Promise<InspirationVideoData[]> {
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
    return [];
  }

  console.log(`[IG Inspiration] RapidAPI returned ${rawPosts.length} posts for @${cleanUsername}`);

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

    videos.push({
      platformVideoId: String(media.pk ?? media.id ?? ""),
      caption: rawCaption,
      thumbnailUrl:
        media.image_versions2?.candidates?.[0]?.url ??
        media.thumbnail_url ??
        null,
      mediaUrl:
        media.video_versions?.[0]?.url ??
        media.video_url ??
        null,
      postUrl: media.code
        ? `https://www.instagram.com/reel/${media.code}/`
        : `https://www.instagram.com/reel/${media.pk ?? media.id}/`,
      viewCount: Number(media.play_count ?? media.view_count ?? 0),
      likeCount: Number(media.like_count ?? 0),
      commentCount: Number(media.comment_count ?? 0),
      postedAt: new Date(
        (Number(media.taken_at ?? 0)) * 1000 || Date.now()
      ),
    });

    if (videos.length >= limit) break;
  }

  console.log(`[IG Inspiration] ${videos.length} videos (of ${rawPosts.length} posts) for @${cleanUsername}`);
  return videos;
}

/**
 * Scrape Instagram videos using Apify's Instagram Scraper actor.
 * Most reliable method — Apify handles proxy rotation and anti-bot internally.
 * Free tier: $5/month in credits (~3,300 profile scrapes).
 * Requires APIFY_TOKEN env var.
 */
export async function scrapeInstagramViaApify(
  targetUsername: string,
  limit = 50
): Promise<InspirationVideoData[]> {
  const token = process.env.APIFY_TOKEN;
  if (!token) {
    throw new Error("No APIFY_TOKEN configured");
  }

  const cleanUsername = targetUsername.replace(/^@/, "");
  console.log(`[IG Inspiration] Scraping @${cleanUsername} via Apify`);

  const { ApifyClient } = await import("apify-client");
  const client = new ApifyClient({ token });

  const run = await client.actor("apify/instagram-scraper").call(
    {
      directUrls: [`https://www.instagram.com/${cleanUsername}/`],
      resultsType: "posts",
      resultsLimit: limit,
    },
    {
      timeout: 120, // 2 minute timeout
      memory: 256,
    }
  );

  const { items } = await client.dataset(run.defaultDatasetId).listItems();

  if (!items || items.length === 0) {
    console.warn(`[IG Inspiration] Apify returned 0 posts for @${cleanUsername}`);
    return [];
  }

  console.log(`[IG Inspiration] Apify returned ${items.length} posts for @${cleanUsername}`);

  const videos: InspirationVideoData[] = [];
  for (const post of items) {
    // Only include video/reel content
    if (post.type !== "Video") continue;

    videos.push({
      platformVideoId: String(post.shortCode ?? post.id ?? ""),
      caption: (post.caption as string) ?? null,
      thumbnailUrl: (post.displayUrl as string) ?? null,
      mediaUrl: (post.videoUrl as string) ?? null,
      postUrl:
        (post.url as string) ??
        `https://www.instagram.com/reel/${post.shortCode}/`,
      viewCount: Number(post.videoViewCount ?? post.videoPlayCount ?? 0),
      likeCount: Number(post.likesCount ?? 0),
      commentCount: Number(post.commentsCount ?? 0),
      postedAt: post.timestamp
        ? new Date(post.timestamp as string)
        : new Date(),
    });
  }

  console.log(`[IG Inspiration] ${videos.length} videos (of ${items.length} posts) for @${cleanUsername}`);
  return videos;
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
