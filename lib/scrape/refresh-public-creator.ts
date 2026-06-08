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
  fetchInstagramCreatorPostsViaRapidApi,
  fetchInstagramCreatorPostsViaRapidApiWithCutoff,
  scrapeInstagramInspiration,
  scrapeInstagramViaWebApi,
} from "./instagram-inspiration";
import type { InspirationVideoData } from "./instagram-inspiration";
import { scrapeTikTokInspiration } from "./tiktok-inspiration";
import type { IncrementalSyncOptions } from "./incremental-sync";
import { mirrorThumbnails } from "@/lib/inspiration/thumbnail-mirror";

interface RefreshResult {
  creatorId: string;
  username: string;
  platform: string;
  videosFound: number;
  error?: string;
}

/**
 * Returns true only when `arr` is a non-empty array. Crucial for the IG
 * fallback chain — `if (!scrapedVideos)` treats `[]` as truthy, which causes
 * a successful-but-empty response (rate limit, banned, etc.) to short-circuit
 * the rest of the fallback chain and falsely look like a "successful 0-video
 * scrape". Use this guard instead.
 */
function hasResults(
  arr: InspirationVideoData[] | null | undefined,
): arr is InspirationVideoData[] {
  return Array.isArray(arr) && arr.length > 0;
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
    let scrapedVideos: InspirationVideoData[] | undefined;

    // Build the set of platformVideoIds we already have for this creator.
    // Used by the IG RapidAPI scraper's incremental-sync cutoff: posts that
    // are BOTH > 30d old AND already in this set are skipped (almost-certainly
    // stable metadata), dramatically reducing RapidAPI 429 risk + monthly
    // quota usage for established creators where most history is already
    // synced. The select-only-id query is cheap (single column, indexed).
    const knownVideoRows = await prisma.publicCreatorVideo.findMany({
      where: { creatorId: creator.id },
      select: { platformVideoId: true },
    });
    const knownPlatformPostIds = new Set(
      knownVideoRows.map((r) => r.platformVideoId),
    );
    const incrementalSync: IncrementalSyncOptions = { knownPlatformPostIds };

    if (creator.platform === "INSTAGRAM") {
      // Priority: 1) Free web API (preferred — no cost/quota)
      //           2) RapidAPI (paid backup — instagram-scraper-stable-api)
      //           3) Graph API (last resort — business/creator accounts only)
      //
      // NOTE: `hasResults` is used in every fallback check below instead of
      // `!scrapedVideos`. An empty array `[]` is truthy and would otherwise
      // short-circuit the chain — silently treating a rate-limited / banned /
      // 0-post response as "success", clearing scrapeError, and bumping
      // lastScrapedAt. That made admin dashboards lie. Don't regress this.
      const errors: string[] = [];

      // Tracks whether any scraper completed with the incremental-sync
      // cutoff applied — that's a SUCCESS (the scrape worked, we just
      // didn't need any new uploads), not a "fall through to next scraper"
      // signal. Distinct from `hasResults(scrapedVideos)` because the
      // cutoff legitimately produces empty results.
      let cutoffApplied = false;

      // 1) Free web API (with retry on 429)
      try {
        scrapedVideos = await scrapeInstagramViaWebApi(creator.username);
        if (!hasResults(scrapedVideos)) {
          errors.push("Web API: returned 0 videos");
          console.warn(
            `[PublicCreator Refresh] Web API returned 0 videos for @${creator.username}, trying RapidAPI`,
          );
        }
      } catch (webErr: unknown) {
        const webMsg = webErr instanceof Error ? webErr.message : String(webErr);
        errors.push(`Web API: ${webMsg}`);
        console.warn(
          `[PublicCreator Refresh] Web API failed for @${creator.username}: ${webMsg}, trying RapidAPI`,
        );
      }

      // 2) RapidAPI (paid backup — instagram-scraper-stable-api).
      // Skip when the key is missing so the error chain stays informative
      // instead of throwing "No RAPIDAPI_KEY configured" inside the helper.
      if (!hasResults(scrapedVideos)) {
        if (!process.env.RAPIDAPI_KEY) {
          // Distinctive WARN tag — operator-action signal in Railway logs.
          console.warn(
            "[PublicCreator Refresh] bail=no-rapidapi-key — RAPIDAPI_KEY not set; skipping RapidAPI fallback",
          );
          errors.push("RapidAPI: skipped (no RAPIDAPI_KEY configured)");
        } else {
          try {
            // Use the cutoff-aware variant so we can tell "cutoff fired,
            // no new content" (a SUCCESS — skip Graph fallback) from
            // "scrape failed / 0 posts" (fall through as before). Without
            // this distinction the chain treats every "no new uploads
            // for this incremental refresh" as a failure and burns a
            // Graph API call + sets scrapeError on a healthy account.
            const rapidResult =
              await fetchInstagramCreatorPostsViaRapidApiWithCutoff(
                creator.username,
                50,
                incrementalSync,
              );
            scrapedVideos = rapidResult.videos;
            if (rapidResult.cutoffApplied) {
              // Successful incremental refresh — even if `videos` is now
              // empty, every newer post and every backfill gap older than
              // 30d was already accounted for. Don't fall through.
              cutoffApplied = true;
              console.log(
                `[PublicCreator Refresh] @${creator.username}: RapidAPI cutoff fired ` +
                  `(${rapidResult.videos.length} new/refreshed videos) — skipping Graph API fallback`,
              );
            } else if (!hasResults(scrapedVideos)) {
              errors.push("RapidAPI: returned 0 videos");
              console.warn(
                `[PublicCreator Refresh] RapidAPI returned 0 videos for @${creator.username}, trying Graph API`,
              );
            }
          } catch (rapidErr: unknown) {
            const rapidMsg = rapidErr instanceof Error ? rapidErr.message : String(rapidErr);
            errors.push(`RapidAPI: ${rapidMsg}`);
            console.warn(
              `[PublicCreator Refresh] RapidAPI failed for @${creator.username}: ${rapidMsg}, trying Graph API`,
            );
          }
        }
      }

      // 3) Graph API (last resort — only works for business/creator targets).
      // Skip entirely if a previous refresh proved this account is Personal —
      // saves one wasted API call per refresh cycle.
      // Also skipped when the RapidAPI cutoff fired: that's an already-
      // successful incremental refresh, not a failure to fall through.
      if (!cutoffApplied && !hasResults(scrapedVideos)) {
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
              if (!hasResults(scrapedVideos)) {
                errors.push("Graph API: returned 0 videos");
              }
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

      if (!cutoffApplied && !hasResults(scrapedVideos)) {
        throw new Error(
          `Could not scrape @${creator.username}. All methods failed: ${errors.join(" | ")}`,
        );
      }
    } else if (creator.platform === "TIKTOK") {
      // TikTok — public profile scraping, no auth needed
      scrapedVideos = await scrapeTikTokInspiration(creator.username);
    } else {
      // YOUTUBE (or any future platform) — the per-account scraper is not
      // implemented for YouTube. Skip gracefully instead of throwing: a thrown
      // error here bubbles up to the worker (job marked failed) and to the
      // synchronous API routes (500 surfaced to the user). YouTube view counts
      // are kept current via the official API view-sync path
      // (PlatformPost.viewCount), NOT via this scraper — so skipping here loses
      // nothing. We intentionally do NOT fall through to another platform's
      // scraper. Returns a clean success-shaped result (no `error`, no
      // scrapeError write) so already-queued YOUTUBE jobs drain silently and no
      // red error surfaces in the UI.
      console.log(
        `[PublicCreator Refresh] Skipping ${creator.platform} @${creator.username} — per-account scraping is not implemented for this platform`,
      );
      return {
        creatorId: creator.id,
        username: creator.username,
        platform: creator.platform,
        videosFound: 0,
      };
    }

    // Upsert videos into the shared PublicCreatorVideo table.
    // Narrowing via `hasResults` above does not survive across the platform
    // branches under strict null checks — capture into a local const that's
    // unambiguously a non-empty array at this point.
    const videosToUpsert: InspirationVideoData[] = scrapedVideos ?? [];

    // Mirror each scraped thumbnail to durable storage BEFORE the upsert loop.
    // This is a parallel writer to the same PublicCreatorVideo table that
    // popular-creator-sync.ts mirrors — the raw IG/TikTok CDN URLs are signed
    // and expire within hours, and /api/proxy/thumbnail does NOT re-sign them,
    // so a stored signed URL renders a blank card once it expires. Mirroring
    // downloads the bytes into our own S3/CDN and returns a durable URL. Done
    // as a bounded-concurrency batch (default 5 in-flight) so a large creator
    // refresh neither serializes N round-trips nor blasts N at once. Best-
    // effort and idempotent: already-durable URLs are skipped (no re-download)
    // and any mirror failure falls back to the original URL — it can never
    // throw or abort the refresh. Keys match popular-creator-sync's scheme
    // (`creator-<id>-<platformVideoId>`) so both writers mirror to the same
    // storage path for a given video.
    const mirroredThumbnails = await mirrorThumbnails(
      videosToUpsert.map((video) => ({
        key: `creator-${creator.id}-${video.platformVideoId}`,
        url: video.thumbnailUrl,
      })),
    );

    let upsertCount = 0;
    for (let i = 0; i < videosToUpsert.length; i++) {
      const video = videosToUpsert[i];
      // Defense-in-depth guard (mirrors instagram-inspiration.ts:747): skip any
      // video with an empty platformVideoId. PublicCreatorVideo.platformVideoId
      // is a non-nullable String and the unique constraint is
      // @@unique([creatorId, platformVideoId]), so '' is a legal value — every
      // empty-id item would collide on (creatorId, '') and N videos would
      // collapse into one garbage row (last-write-wins postUrl). The TikTok
      // mappers now filter these at the source, but this guard ensures the
      // shared table stays clean regardless of which scraper produced the data.
      if (!video.platformVideoId) {
        console.warn(
          `[PublicCreator Refresh] Skipping video with empty platformVideoId for @${creator.username} (postUrl: ${video.postUrl})`,
        );
        continue;
      }
      const thumbnailUrl = mirroredThumbnails[i];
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
          thumbnailUrl,
          mediaUrl: video.mediaUrl ?? null,
          postUrl: video.postUrl,
          viewCount: video.viewCount,
          likeCount: video.likeCount,
          commentCount: video.commentCount,
          postedAt: video.postedAt,
        },
        update: {
          caption: video.caption,
          thumbnailUrl,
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
  // last-resort Graph API backup if the free web API + RapidAPI both fail
  // for a given creator).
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
