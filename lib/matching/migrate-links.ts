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
      // MONEY-SAFETY (override attribution round 4): the group membership isn't
      // the only durable state on the old row. The BRAND's payout decision
      // (manualEarningsOverride + its attribution), the creator/brand exclusion
      // + mark-irrelevant flags all live on the PlatformPost. If we transfer the
      // link but NOT these, a reconnect silently drops the brand's override
      // (the new row pays STANDARD) and any disowned/excluded state — so carry
      // them onto the new row in the SAME transaction as the link move.
      manualEarningsOverride: true,
      overrideSource: true,
      overrideOriginalCents: true,
      overrideReason: true,
      excludeFromEarnings: true,
      markedIrrelevantAt: true,
      markedIrrelevantBy: true,
    },
  });

  if (oldLinkedPosts.length === 0) return { migrated: 0, cleaned: 0 };

  // Build a map: platformPostId -> old post state (link + payout/exclusion/
  // irrelevance attribution to transfer atomically with the link).
  const oldLinkMap = new Map(
    oldLinkedPosts
      .filter((p) => p.unifiedVideoLink)
      .map((p) => [
        p.platformPostId,
        {
          link: p.unifiedVideoLink!,
          attribution: {
            manualEarningsOverride: p.manualEarningsOverride,
            overrideSource: p.overrideSource,
            overrideOriginalCents: p.overrideOriginalCents,
            overrideReason: p.overrideReason,
            excludeFromEarnings: p.excludeFromEarnings,
            markedIrrelevantAt: p.markedIrrelevantAt,
            markedIrrelevantBy: p.markedIrrelevantBy,
          },
        },
      ])
  );

  let migrated = 0;
  let cleaned = 0;

  for (const newPost of newPosts) {
    const oldEntry = oldLinkMap.get(newPost.platformPostId);
    if (!oldEntry) continue;
    const oldLink = oldEntry.link;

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
        // Carry the brand payout decision + exclusion/irrelevance flags onto
        // the new row IN THE SAME transaction — the reconnect must not drop the
        // brand's override or the disowned/excluded state (money-safety R4).
        prisma.platformPost.update({
          where: { id: newPost.id },
          data: oldEntry.attribution,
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
