/**
 * Dedupe connected accounts after an OAuth reconnect.
 *
 * Why this exists:
 *   The unique constraint on ConnectedAccount is
 *   `(userId, platform, platformUserId)`. When TikTok (or, rarely, IG) issues
 *   a different platformUserId for the same human on reconnect, the upsert
 *   creates a *new* row instead of updating the old one — the user ends up
 *   seeing two cards for the same handle.
 *
 *   Note: this app DOES support multi-account per platform (a single user can
 *   connect @brand_a and @brand_b on the same platform). We must only merge
 *   rows with the *same username*. Matching by (userId, platform) alone would
 *   incorrectly collapse legitimate multi-account setups.
 *
 * Strategy:
 *   1. Find every ConnectedAccount with same (userId, platform, username) as
 *      the canonical row, excluding the canonical row itself.
 *   2. Re-point each cascading child (PostTarget, EngagementSession,
 *      PlatformPost) from the stale row to the canonical row so history is
 *      preserved. Inserts that would collide with the canonical row's
 *      existing rows are dropped — they'd be exact duplicates anyway.
 *   3. Delete the now-orphaned stale rows.
 *
 * Runs in a single transaction so we never leave the DB half-merged.
 */
import { prisma } from "@/lib/prisma";
import type { Platform } from "@prisma/client";

export interface DedupeResult {
  canonicalId: string;
  removedAccountIds: string[];
  rePointed: {
    postTargets: number;
    engagementSessions: number;
    platformPosts: number;
  };
}

/**
 * Merge other (userId, platform, username) ConnectedAccount rows into
 * `canonicalId`. Username match is case-insensitive. No-op if no duplicates.
 */
export async function dedupeConnectedAccounts(
  userId: string,
  platform: Platform,
  canonicalId: string,
  username: string,
): Promise<DedupeResult> {
  return prisma.$transaction(
    async (tx) => {
    const stale = await tx.connectedAccount.findMany({
      where: {
        userId,
        platform,
        username: { equals: username, mode: "insensitive" },
        id: { not: canonicalId },
      },
      select: { id: true },
    });

    if (stale.length === 0) {
      return {
        canonicalId,
        removedAccountIds: [],
        rePointed: { postTargets: 0, engagementSessions: 0, platformPosts: 0 },
      };
    }

    const staleIds = stale.map((s) => s.id);

    // ── Re-point PostTarget (unique on scheduledPostId + connectedAccountId) ──
    const targets = await tx.postTarget.findMany({
      where: { connectedAccountId: { in: staleIds } },
      select: { id: true, scheduledPostId: true },
    });
    let postTargetsRePointed = 0;
    for (const t of targets) {
      const collision = await tx.postTarget.findUnique({
        where: {
          scheduledPostId_connectedAccountId: {
            scheduledPostId: t.scheduledPostId,
            connectedAccountId: canonicalId,
          },
        },
        select: { id: true },
      });
      if (collision) {
        await tx.postTarget.delete({ where: { id: t.id } });
      } else {
        await tx.postTarget.update({
          where: { id: t.id },
          data: { connectedAccountId: canonicalId },
        });
        postTargetsRePointed += 1;
      }
    }

    // ── Re-point EngagementSession (no relevant unique constraint) ──
    const engagementSessionsRePointed = await tx.engagementSession.updateMany({
      where: { connectedAccountId: { in: staleIds } },
      data: { connectedAccountId: canonicalId },
    });

    // ── Re-point PlatformPost (unique on connectedAccountId + platformPostId) ──
    const posts = await tx.platformPost.findMany({
      where: { connectedAccountId: { in: staleIds } },
      select: { id: true, platformPostId: true },
    });
    let platformPostsRePointed = 0;
    for (const p of posts) {
      const collision = await tx.platformPost.findUnique({
        where: {
          connectedAccountId_platformPostId: {
            connectedAccountId: canonicalId,
            platformPostId: p.platformPostId,
          },
        },
        select: { id: true },
      });
      if (collision) {
        await tx.platformPost.delete({ where: { id: p.id } });
      } else {
        await tx.platformPost.update({
          where: { id: p.id },
          data: { connectedAccountId: canonicalId },
        });
        platformPostsRePointed += 1;
      }
    }

    // ── Drop the stale ConnectedAccount rows ──
    await tx.connectedAccount.deleteMany({
      where: { id: { in: staleIds } },
    });

    return {
      canonicalId,
      removedAccountIds: staleIds,
      rePointed: {
        postTargets: postTargetsRePointed,
        engagementSessions: engagementSessionsRePointed.count,
        platformPosts: platformPostsRePointed,
      },
    };
  },
  // Default Prisma interactive-tx limit is 5 s. Re-pointing a year of post
  // history per account can need more — give it room.
  { maxWait: 5_000, timeout: 60_000 },
);
}
