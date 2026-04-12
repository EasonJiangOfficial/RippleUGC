/**
 * Migrate UnifiedVideoLinks from old (disconnected) PlatformPosts to new ones.
 *
 * When a user disconnects and reconnects a social account, a new
 * ConnectedAccount may be created (different open_id or fresh row).
 * The sync creates new PlatformPost records under the new account,
 * but the old PlatformPosts (under the disconnected account) still
 * hold the UnifiedVideoLink references (including manual matches).
 *
 * This function finds old PlatformPosts that share the same
 * platformPostId (the actual IG/TikTok video ID) with new posts
 * and transfers the UnifiedVideoLink to the new record.
 */
import { prisma } from "@/lib/prisma";

interface MigrateResult {
  migrated: number;
  cleaned: number;
}

export async function migrateLinksAfterReconnect(
  userId: string,
  newAccountId: string
): Promise<MigrateResult> {
  // Get all new PlatformPosts for this account that have no unified link
  const newPosts = await prisma.platformPost.findMany({
    where: {
      connectedAccountId: newAccountId,
      unifiedVideoLink: null,
    },
    select: { id: true, platformPostId: true },
  });

  if (newPosts.length === 0) return { migrated: 0, cleaned: 0 };

  // Find old PlatformPosts with matching platformPostIds that DO have unified links
  // These are from disconnected accounts belonging to the same user
  const platformPostIds = newPosts.map((p) => p.platformPostId);

  const oldLinkedPosts = await prisma.platformPost.findMany({
    where: {
      platformPostId: { in: platformPostIds },
      connectedAccountId: { not: newAccountId },
      connectedAccount: {
        userId,
        disconnectedAt: { not: null },
      },
      unifiedVideoLink: { isNot: null },
    },
    select: {
      id: true,
      platformPostId: true,
      unifiedVideoLink: {
        select: { id: true, unifiedVideoId: true, manualOverride: true },
      },
    },
  });

  if (oldLinkedPosts.length === 0) return { migrated: 0, cleaned: 0 };

  // Build a map: platformPostId -> old link info
  const oldLinkMap = new Map(
    oldLinkedPosts
      .filter((p) => p.unifiedVideoLink)
      .map((p) => [p.platformPostId, p.unifiedVideoLink!])
  );

  let migrated = 0;
  let cleaned = 0;

  for (const newPost of newPosts) {
    const oldLink = oldLinkMap.get(newPost.platformPostId);
    if (!oldLink) continue;

    try {
      await prisma.$transaction([
        // Remove the old link
        prisma.unifiedVideoLink.delete({ where: { id: oldLink.id } }),
        // Create a new link pointing to the new PlatformPost
        prisma.unifiedVideoLink.create({
          data: {
            unifiedVideoId: oldLink.unifiedVideoId,
            platformPostId: newPost.id,
            manualOverride: oldLink.manualOverride,
          },
        }),
      ]);
      migrated++;
    } catch (err) {
      // Skip if there's a unique constraint violation (already linked)
      console.warn(`[migrate-links] Skipped ${newPost.platformPostId}:`, err);
    }
  }

  // Clean up empty UnifiedVideo groups (all links removed)
  const emptyGroups = await prisma.unifiedVideo.findMany({
    where: {
      userId,
      links: { none: {} },
    },
    select: { id: true },
  });

  if (emptyGroups.length > 0) {
    await prisma.unifiedVideo.deleteMany({
      where: { id: { in: emptyGroups.map((g) => g.id) } },
    });
    cleaned = emptyGroups.length;
  }

  console.log(
    `[migrate-links] Migrated ${migrated} links for account ${newAccountId}, cleaned ${cleaned} empty groups`
  );
  return { migrated, cleaned };
}
