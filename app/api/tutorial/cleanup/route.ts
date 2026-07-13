/**
 * POST /api/tutorial/cleanup — Remove all tutorial demo data for the current user.
 *
 * LEGACY JANITOR. The old simulated demo tour (its seed/fake-post routes are
 * gone — replaced by the real first-campaign wizard at /onboarding) left
 * seeded "[Tutorial] " rows on accounts that were mid-demo when it was
 * removed. The wizard fires this route on finish to purge them; it is a
 * no-op for everyone else.
 *
 * Finds all records with the "[Tutorial] " prefix and deletes them.
 * The user's real campaign is preserved — only fake accounts, videos, posts,
 * and platform posts are removed.
 * Safe to call multiple times (idempotent).
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

const TUTORIAL_PREFIX = "[Tutorial] ";

async function postHandler() {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Find tutorial connected accounts (fake ones)
  const tutorialAccounts = await prisma.connectedAccount.findMany({
    where: { userId: userId!, username: { startsWith: TUTORIAL_PREFIX } },
    select: { id: true },
  });
  const accountIds = tutorialAccounts.map((a) => a.id);

  // Find tutorial videos (fake ones)
  const tutorialVideos = await prisma.video.findMany({
    where: { userId: userId!, filename: { startsWith: TUTORIAL_PREFIX } },
    select: { id: true },
  });
  const videoIds = tutorialVideos.map((v) => v.id);

  // Find tutorial posts (by description prefix or linked to tutorial accounts)
  const tutorialPosts = await prisma.scheduledPost.findMany({
    where: {
      userId: userId!,
      description: { startsWith: TUTORIAL_PREFIX },
    },
    select: { id: true },
  });
  const postIds = tutorialPosts.map((p) => p.id);

  // Delete in order respecting foreign keys (most dependent first)

  // Delete platform posts for tutorial accounts
  if (accountIds.length > 0) {
    await prisma.platformPost.deleteMany({
      where: {
        connectedAccountId: { in: accountIds },
        platformPostId: { startsWith: "tutorial_" },
      },
    });
  }

  // Delete scheduled posts (cascades to PostTarget, PostLog, etc.)
  if (postIds.length > 0) {
    await prisma.scheduledPost.deleteMany({
      where: { id: { in: postIds } },
    });
  }

  // Delete videos
  if (videoIds.length > 0) {
    await prisma.video.deleteMany({
      where: { id: { in: videoIds } },
    });
  }

  // Delete connected accounts (fake tutorial ones only)
  if (accountIds.length > 0) {
    await prisma.connectedAccount.deleteMany({
      where: { id: { in: accountIds } },
    });
  }

  // NOTE: We do NOT delete the user's campaign — it's their real campaign.
  // Only the fake data seeded into it is removed.

  // Mark onboarding as complete so user is never redirected back to tutorial
  await prisma.user.update({
    where: { id: userId! },
    data: { onboardingCompleted: true },
  }).catch(() => {});

  return NextResponse.json({
    success: true,
    deleted: {
      accounts: accountIds.length,
      videos: videoIds.length,
      posts: postIds.length,
    },
  });
}

export const POST = withJsonErrorBoundary("tutorial/cleanup POST", postHandler);
