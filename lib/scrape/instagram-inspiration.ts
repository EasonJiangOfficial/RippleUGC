/**
 * Fetch public Instagram profile videos.
 *
 * Strategy 1 (preferred): Graph API business_discovery (requires connected IG account).
 * Strategy 2 (fallback):  RapidAPI Instagram Scraper (requires RAPIDAPI_KEY).
 *
 * Docs: https://developers.facebook.com/docs/instagram-api/guides/business-discovery
 */
import axios from "axios";

const GRAPH = "https://graph.instagram.com/v21.0";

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
 * Scrape Instagram videos using RapidAPI as a fallback when no IG auth is available.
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
    } catch (err: any) {
      const status = err.response?.status;
      const fbError = err.response?.data?.error;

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
