/**
 * Auto-link PlatformPosts that originated from the same ScheduledPost.
 *
 * When a user publishes a video to both Instagram and TikTok via the
 * platform, we know they are the same video. This links them into a
 * UnifiedVideo without needing hash matching.
 */
import { prisma } from "@/lib/prisma";

interface LinkResult {
  groupsCreated: number;
  linksCreated: number;
}

/**
 * Group cross-platform PlatformPosts that originated from the same
 * ScheduledPost into a UnifiedVideo.
 *
 * Pass `scheduledPostId` to process just one post — the worker does this
 * after a publish so it doesn't re-scan the user's entire history on every
 * publish (scenarios P1-10, an N+1 over all published posts). Omit it to
 * process every published post for the user (used by the daily cron).
 */
export async function linkFromScheduledPosts(
  userId: string,
  scheduledPostId?: string,
): Promise<LinkResult> {
  // Find published scheduled posts with targets that have platformPostIds.
  // Scoped to one post when `scheduledPostId` is given.
  const scheduledPosts = await prisma.scheduledPost.findMany({
    where: {
      userId,
      ...(scheduledPostId ? { id: scheduledPostId } : {}),
      status: { in: ["PUBLISHED", "PARTIALLY_PUBLISHED"] },
      targets: {
        some: {
          platformPostId: { not: null },
        },
      },
    },
    select: {
      id: true,
      videoId: true,
      targets: {
        where: { platformPostId: { not: null } },
        select: {
          connectedAccountId: true,
          platformPostId: true,
        },
      },
    },
  });

  let groupsCreated = 0;
  let linksCreated = 0;

  for (const post of scheduledPosts) {
    if (post.targets.length < 2) continue;

    // Find the PlatformPost records for each target
    const allPlatformPosts = await prisma.platformPost.findMany({
      where: {
        OR: post.targets.map((t) => ({
          connectedAccountId: t.connectedAccountId,
          platformPostId: t.platformPostId!,
        })),
      },
      select: {
        id: true,
        connectedAccount: { select: { platform: true, campaignId: true } },
        unifiedVideoLink: { select: { unifiedVideoId: true } },
      },
    });

    // A UnifiedVideo only ever holds posts from the SAME campaign. Drop
    // posts whose account has a null campaignId, then group by campaignId
    // and keep the largest single-campaign cohort. Posts published under
    // different campaigns must never land in the same group.
    const byCampaign = new Map<string, (typeof allPlatformPosts)[number][]>();
    for (const p of allPlatformPosts) {
      const campaignId = p.connectedAccount.campaignId;
      if (campaignId === null) continue;
      const bucket = byCampaign.get(campaignId);
      if (bucket) bucket.push(p);
      else byCampaign.set(campaignId, [p]);
    }
    let sameCampaignPosts: (typeof allPlatformPosts)[number][] = [];
    for (const bucket of byCampaign.values()) {
      if (bucket.length > sameCampaignPosts.length) sameCampaignPosts = bucket;
    }

    // Take at most one post per platform — a UnifiedVideo holds one
    // Instagram + one TikTok + one YouTube post (max 3). A video the
    // user published to ANY 2+ platforms (IG+TikTok, IG+YouTube,
    // TikTok+YouTube, or all three) should be grouped.
    const byPlatform = new Map<string, (typeof allPlatformPosts)[number]>();
    for (const p of sameCampaignPosts) {
      const platform = p.connectedAccount.platform;
      if (!byPlatform.has(platform)) byPlatform.set(platform, p);
    }
    const platformPosts = Array.from(byPlatform.values());
    if (platformPosts.length < 2) continue; // need 2+ distinct platforms


    // Check if any are already in a group
    const existingGroupId = platformPosts.find(
      (p) => p.unifiedVideoLink
    )?.unifiedVideoLink?.unifiedVideoId;

    // Filter to only un-linked posts
    const unlinked = platformPosts.filter((p) => !p.unifiedVideoLink);
    if (unlinked.length === 0) continue;

    if (existingGroupId) {
      // Add unlinked posts to the existing group
      await prisma.unifiedVideoLink.createMany({
        data: unlinked.map((p) => ({
          unifiedVideoId: existingGroupId,
          platformPostId: p.id,
        })),
        skipDuplicates: true,
      });
      linksCreated += unlinked.length;
    } else {
      // Create a new group with all posts
      await prisma.unifiedVideo.create({
        data: {
          userId,
          videoId: post.videoId,
          links: {
            create: platformPosts.map((p) => ({
              platformPostId: p.id,
            })),
          },
        },
      });
      groupsCreated++;
      linksCreated += platformPosts.length;
    }
  }

  console.log(
    `[Matching] Scheduled post linking: ${groupsCreated} groups, ${linksCreated} links`
  );
  return { groupsCreated, linksCreated };
}
