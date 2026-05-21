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
 * For all published ScheduledPosts belonging to a user, find PostTargets
 * that have a platformPostId, locate the corresponding PlatformPosts,
 * and group them into a UnifiedVideo.
 */
export async function linkFromScheduledPosts(
  userId: string
): Promise<LinkResult> {
  // Find all published scheduled posts with 2+ targets that have platformPostIds
  const scheduledPosts = await prisma.scheduledPost.findMany({
    where: {
      userId,
      status: "PUBLISHED",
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
        connectedAccount: { select: { platform: true } },
        unifiedVideoLink: { select: { unifiedVideoId: true } },
      },
    });

    // Take at most one post per platform — a UnifiedVideo holds one
    // Instagram + one TikTok + one YouTube post (max 3). A video the
    // user published to ANY 2+ platforms (IG+TikTok, IG+YouTube,
    // TikTok+YouTube, or all three) should be grouped.
    const byPlatform = new Map<string, (typeof allPlatformPosts)[number]>();
    for (const p of allPlatformPosts) {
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
