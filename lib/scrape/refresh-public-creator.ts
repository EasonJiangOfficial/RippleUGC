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
import {
  scrapeInstagramInspiration,
  scrapeInstagramViaApify,
  scrapeInstagramViaRapidApi,
  scrapeInstagramViaWebApi,
} from "./instagram-inspiration";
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
  igAuth?: { accessToken: string; platformUserId: string },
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
      // Priority: 1) Free web API (preferred — no cost/quota)
      //           2) Apify  3) RapidAPI  4) Graph API (paid backups; only used
      //           when the free web API fails so we don't burn quota)
      const errors: string[] = [];

      // 1) Free web API (with retry on 429)
      try {
        scrapedVideos = await scrapeInstagramViaWebApi(creator.username);
      } catch (webErr: unknown) {
        const webMsg = webErr instanceof Error ? webErr.message : String(webErr);
        errors.push(`Web API: ${webMsg}`);
        console.warn(
          `[PublicCreator Refresh] Web API failed for @${creator.username}: ${webMsg}, trying Apify`,
        );
      }

      // 2) Apify (paid backup — handles proxies and anti-bot internally)
      if (!scrapedVideos && process.env.APIFY_TOKEN) {
        try {
          scrapedVideos = await scrapeInstagramViaApify(creator.username);
        } catch (apifyErr: unknown) {
          const apifyMsg = apifyErr instanceof Error ? apifyErr.message : String(apifyErr);
          errors.push(`Apify: ${apifyMsg}`);
          console.warn(
            `[PublicCreator Refresh] Apify failed for @${creator.username}: ${apifyMsg}, trying RapidAPI`,
          );
        }
      }

      // 3) RapidAPI (paid backup)
      if (!scrapedVideos) {
        try {
          scrapedVideos = await scrapeInstagramViaRapidApi(creator.username);
        } catch (rapidErr: unknown) {
          const rapidMsg = rapidErr instanceof Error ? rapidErr.message : String(rapidErr);
          errors.push(`RapidAPI: ${rapidMsg}`);
          console.warn(
            `[PublicCreator Refresh] RapidAPI failed for @${creator.username}: ${rapidMsg}, trying Graph API`,
          );
        }
      }

      // 4) Graph API (last resort — only works for business/creator targets).
      // Skip entirely if a previous refresh proved this account is Personal —
      // saves one wasted API call per refresh cycle.
      if (!scrapedVideos) {
        if (creator.graphApiUnavailable) {
          errors.push(
            "Graph API: skipped (account is Personal — business_discovery not supported)",
          );
        } else {
          const auth = igAuth ?? (await findIgAuth());
          if (auth) {
            try {
              scrapedVideos = await scrapeInstagramInspiration(
                creator.username,
                auth.accessToken,
                auth.platformUserId,
              );
            } catch (graphErr: unknown) {
              const graphMsg =
                graphErr instanceof Error ? graphErr.message : String(graphErr);
              errors.push(`Graph API: ${graphMsg}`);
              // If business_discovery says the field doesn't exist, the
              // account is Personal — flag it so we skip this path next time.
              if (graphMsg.includes("nonexisting field") && graphMsg.includes("business_discovery")) {
                await prisma.publicCreator
                  .update({
                    where: { id: creator.id },
                    data: { graphApiUnavailable: true },
                  })
                  .catch(() => {
                    // Ignore — this is an optimization, not critical.
                  });
                console.log(
                  `[PublicCreator Refresh] Marked @${creator.username} as graphApiUnavailable (Personal account)`,
                );
              }
            }
          } else {
            errors.push("Graph API: No connected Instagram account available");
          }
        }
      }

      if (!scrapedVideos) {
        throw new Error(
          `Could not scrape @${creator.username}. All methods failed: ${errors.join(" | ")}`,
        );
      }
    } else if (creator.platform === "TIKTOK") {
      // TikTok — public profile scraping, no auth needed
      scrapedVideos = await scrapeTikTokInspiration(creator.username);
    } else {
      // YOUTUBE (or any future platform) — the worker doesn't have a
      // YouTube branch yet, so refuse rather than silently fall through to
      // a different platform's scraper (codex-review-P1-v3).
      throw new Error(
        `Scraping for platform "${creator.platform}" is not yet implemented at the worker level — refusing to fall through to a different platform's scraper.`,
      );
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

  // Pre-fetch one IG auth to share across all creators (only used as the
  // last-resort Graph API backup if the free web API + Apify + RapidAPI all
  // fail for a given creator).
  const igAuth = await findIgAuth();

  const results: RefreshResult[] = [];
  for (let i = 0; i < creators.length; i++) {
    const result = await refreshPublicCreator(creators[i].id, igAuth ?? undefined);
    results.push(result);
    // Stagger requests to avoid hitting platform per-IP rate limits.
    if (i < creators.length - 1) {
      await new Promise((r) => setTimeout(r, 2000));
    }
  }

  const succeeded = results.filter((r) => !r.error).length;
  const failed = results.filter((r) => r.error).length;
  console.log(
    `[PublicCreator Bulk Refresh] Done: ${succeeded} succeeded, ${failed} failed`,
  );

  return results;
}

/**
 * Find any connected Instagram account to use for the Graph API backup path.
 * Picks an account with a non-expired token; tries each in updatedAt order.
 */
async function findIgAuth(): Promise<{
  accessToken: string;
  platformUserId: string;
} | null> {
  const accounts = await prisma.connectedAccount.findMany({
    where: {
      platform: "INSTAGRAM",
      // Skip rows with empty/null accessToken (already-cleared corrupted ones).
      accessToken: { not: "" },
      OR: [
        { tokenExpiresAt: null },
        { tokenExpiresAt: { gt: new Date() } },
      ],
    },
    orderBy: { updatedAt: "desc" },
    select: { id: true, accessToken: true, platformUserId: true, username: true },
    take: 5,
  });

  if (accounts.length === 0) {
    const expiredCount = await prisma.connectedAccount.count({
      where: { platform: "INSTAGRAM" },
    });
    if (expiredCount > 0) {
      console.warn(
        `[findIgAuth] Found ${expiredCount} IG account(s) but all tokens are expired. ` +
          "Users need to reconnect their Instagram accounts.",
      );
    }
    return null;
  }

  for (const account of accounts) {
    try {
      const accessToken = decrypt(account.accessToken);
      console.log(`[findIgAuth] Using IG account @${account.username} for scraping`);
      return { accessToken, platformUserId: account.platformUserId };
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      console.warn(
        `[findIgAuth] Failed to decrypt token for @${account.username}: ${errMsg} — clearing the broken token so the user reconnects`,
      );
      // Null out the broken token + mark disconnected so:
      // 1. The account stops appearing in this lookup on every refresh
      // 2. The account UI shows "Reconnect needed"
      // 3. The user re-OAuths and stores a fresh token
      await prisma.connectedAccount
        .update({
          where: { id: account.id },
          data: {
            accessToken: "",
            tokenExpiresAt: new Date(0),
            disconnectedAt: new Date(),
          },
        })
        .catch((updateErr: unknown) => {
          const m = updateErr instanceof Error ? updateErr.message : String(updateErr);
          console.warn(`[findIgAuth] Failed to clear broken token for @${account.username}: ${m}`);
        });
    }
  }

  console.warn("[findIgAuth] All IG account tokens failed to decrypt — Graph API backup unavailable");
  return null;
}
