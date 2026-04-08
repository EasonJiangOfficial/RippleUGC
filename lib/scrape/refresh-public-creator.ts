/**
 * Shared utility to refresh a PublicCreator's videos.
 *
 * Used by:
 * - Individual scrape API routes
 * - Bulk refresh API (admin)
 * - Daily cron job (worker)
 *
 * Writes scraped videos to PublicCreatorVideo (shared across all users).
 */
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";
import { scrapeInstagramInspiration, scrapeInstagramViaRapidApi, scrapeInstagramViaWebApi, scrapeInstagramViaApify } from "./instagram-inspiration";
import { scrapeTikTokInspiration } from "./tiktok-inspiration";

interface RefreshResult {
  creatorId: string;
  username: string;
  platform: string;
  videosFound: number;
  error?: string;
}

/**
 * Refresh a single PublicCreator's video data.
 *
 * For TikTok: no auth needed (public scraping).
 * For Instagram: needs a connected IG account's token (from any user on the platform).
 */
export async function refreshPublicCreator(
  creatorId: string,
  /** Optional: provide an IG access token + user ID. If not provided, will find one from any user. */
  igAuth?: { accessToken: string; platformUserId: string }
): Promise<RefreshResult> {
  const creator = await prisma.publicCreator.findUnique({
    where: { id: creatorId },
  });
  if (!creator) {
    return { creatorId, username: "unknown", platform: "UNKNOWN", videosFound: 0, error: "Creator not found" };
  }

  try {
    let scrapedVideos;

    if (creator.platform === "INSTAGRAM") {
      // Priority: 1) Apify  2) Free web API  3) RapidAPI  4) Graph API
      const errors: string[] = [];

      // 1) Apify (most reliable — handles proxies and anti-bot internally)
      if (process.env.APIFY_TOKEN) {
        try {
          scrapedVideos = await scrapeInstagramViaApify(creator.username);
        } catch (apifyErr: unknown) {
          const apifyMsg = apifyErr instanceof Error ? apifyErr.message : String(apifyErr);
          errors.push(`Apify: ${apifyMsg}`);
          console.warn(
            `[PublicCreator Refresh] Apify failed for @${creator.username}: ${apifyMsg}, trying web API`
          );
        }
      }

      // 2) Free web API (with retry on 429)
      if (!scrapedVideos) {
        try {
          scrapedVideos = await scrapeInstagramViaWebApi(creator.username);
        } catch (webErr: unknown) {
          const webMsg = webErr instanceof Error ? webErr.message : String(webErr);
          errors.push(`Web API: ${webMsg}`);
          console.warn(
            `[PublicCreator Refresh] Web API failed for @${creator.username}: ${webMsg}, trying RapidAPI`
          );
        }
      }

      // 3) RapidAPI (paid fallback)
      if (!scrapedVideos) {
        try {
          scrapedVideos = await scrapeInstagramViaRapidApi(creator.username);
        } catch (rapidErr: unknown) {
          const rapidMsg = rapidErr instanceof Error ? rapidErr.message : String(rapidErr);
          errors.push(`RapidAPI: ${rapidMsg}`);
          console.warn(
            `[PublicCreator Refresh] RapidAPI also failed for @${creator.username}: ${rapidMsg}, trying Graph API`
          );
        }
      }

      // 4) Graph API (only works for business/creator target accounts)
      if (!scrapedVideos) {
        const auth = igAuth ?? (await findIgAuth());
        if (auth) {
          try {
            scrapedVideos = await scrapeInstagramInspiration(
              creator.username,
              auth.accessToken,
              auth.platformUserId
            );
          } catch (graphErr: unknown) {
            errors.push(`Graph API: ${graphErr instanceof Error ? graphErr.message : String(graphErr)}`);
          }
        } else {
          errors.push("Graph API: No connected Instagram account available");
        }
      }

      if (!scrapedVideos) {
        throw new Error(
          `Could not scrape @${creator.username}. All methods failed: ${errors.join(" | ")}`
        );
      }
    } else {
      // TikTok — public profile scraping, no auth needed
      scrapedVideos = await scrapeTikTokInspiration(creator.username);
    }

    // Upsert videos into the shared PublicCreatorVideo table
    let upsertCount = 0;
    for (const video of scrapedVideos) {
      await prisma.publicCreatorVideo.upsert({
        where: {
          creatorId_platformVideoId: {
            creatorId: creator.id,
            platformVideoId: video.platformVideoId,
          },
        },
        create: {
          creatorId: creator.id,
          platformVideoId: video.platformVideoId,
          caption: video.caption,
          thumbnailUrl: video.thumbnailUrl,
          mediaUrl: video.mediaUrl ?? null,
          postUrl: video.postUrl,
          viewCount: video.viewCount,
          likeCount: video.likeCount,
          commentCount: video.commentCount,
          postedAt: video.postedAt,
        },
        update: {
          caption: video.caption,
          thumbnailUrl: video.thumbnailUrl,
          mediaUrl: video.mediaUrl ?? undefined,
          viewCount: video.viewCount,
          likeCount: video.likeCount,
          commentCount: video.commentCount,
        },
      });
      upsertCount++;
    }

    // Mark success
    await prisma.publicCreator.update({
      where: { id: creator.id },
      data: { lastScrapedAt: new Date(), scrapeError: null },
    });

    console.log(
      `[PublicCreator Refresh] ${creator.platform} @${creator.username}: ${upsertCount} videos upserted`
    );

    return {
      creatorId: creator.id,
      username: creator.username,
      platform: creator.platform,
      videosFound: upsertCount,
    };
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : "Unknown error";
    console.error(
      `[PublicCreator Refresh] ${creator.platform} @${creator.username} failed:`,
      errMsg
    );

    await prisma.publicCreator.update({
      where: { id: creator.id },
      data: { scrapeError: errMsg },
    });

    return {
      creatorId: creator.id,
      username: creator.username,
      platform: creator.platform,
      videosFound: 0,
      error: errMsg,
    };
  }
}

/**
 * Alias for refreshPublicCreator — used by admin API for single-creator sync.
 */
export const refreshSinglePublicCreator = refreshPublicCreator;

/**
 * Refresh ALL public creators in the database.
 * Used by the daily cron job and admin bulk refresh.
 */
export async function refreshAllPublicCreators(
  maxCreators = 100
): Promise<RefreshResult[]> {
  const creators = await prisma.publicCreator.findMany({
    orderBy: { lastScrapedAt: "asc" }, // oldest-scraped first
    take: maxCreators,
  });

  if (creators.length === 0) return [];

  console.log(`[PublicCreator Bulk Refresh] Refreshing ${creators.length} creators`);

  // Get a single IG auth to reuse for all Instagram creators
  const igAuth = await findIgAuth();

  const results: RefreshResult[] = [];
  for (let i = 0; i < creators.length; i++) {
    const result = await refreshPublicCreator(creators[i].id, igAuth ?? undefined);
    results.push(result);
    // Stagger requests to avoid RapidAPI rate limits (2s between creators)
    if (i < creators.length - 1) {
      await new Promise((r) => setTimeout(r, 2000));
    }
  }

  const succeeded = results.filter((r) => !r.error).length;
  const failed = results.filter((r) => r.error).length;
  console.log(
    `[PublicCreator Bulk Refresh] Done: ${succeeded} succeeded, ${failed} failed`
  );

  return results;
}

/**
 * Find any connected Instagram account to use for Graph API requests.
 * Picks the one with the most recent token refresh.
 * Only returns accounts with non-expired tokens.
 */
async function findIgAuth(): Promise<{
  accessToken: string;
  platformUserId: string;
} | null> {
  // Find accounts with tokens that haven't expired yet
  const accounts = await prisma.connectedAccount.findMany({
    where: {
      platform: "INSTAGRAM",
      OR: [
        { tokenExpiresAt: null },
        { tokenExpiresAt: { gt: new Date() } },
      ],
    },
    orderBy: { updatedAt: "desc" },
    select: { accessToken: true, platformUserId: true, username: true },
    take: 5,
  });

  if (accounts.length === 0) {
    // Check if there are expired accounts to give a better error message
    const expiredCount = await prisma.connectedAccount.count({
      where: { platform: "INSTAGRAM" },
    });
    if (expiredCount > 0) {
      console.warn(
        `[findIgAuth] Found ${expiredCount} IG account(s) but all tokens are expired. ` +
        "Users need to reconnect their Instagram accounts."
      );
    }
    return null;
  }

  // Try each account — skip any with decrypt failures (key mismatch, corrupted token)
  for (const account of accounts) {
    try {
      const accessToken = decrypt(account.accessToken);
      console.log(`[findIgAuth] Using IG account @${account.username} for scraping`);
      return { accessToken, platformUserId: account.platformUserId };
    } catch (err: unknown) {
      console.warn(
        `[findIgAuth] Failed to decrypt token for @${account.username}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  console.warn("[findIgAuth] All IG account tokens failed to decrypt, falling back to RapidAPI");
  return null;
}
