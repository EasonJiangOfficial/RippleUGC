/**
 * Wipe local post/campaign/video data for a single user.
 *
 * Use when you want a clean slate for a demo or screencast. Keeps the
 * User row and brand/team data. Deletes:
 *   - All Campaigns, Videos, ScheduledPosts, PostTargets, PostLogs,
 *     PlatformPosts, EngagementSessions, UnifiedVideos
 *   - Any soft-deleted (disconnectedAt set) ConnectedAccount rows AND
 *     their cascade children. ACTIVE ConnectedAccount rows are kept.
 *
 * Insights from graph.instagram.com / TikTok APIs will still render —
 * those come live from the platforms themselves and aren't local.
 *
 * Usage:
 *   npx dotenv -e .env.local -- npx tsx scripts/reset-local-data.ts EMAIL [--dry-run]
 *   npx dotenv -e .env.local -- npx tsx scripts/reset-local-data.ts EMAIL --nuke-accounts
 *
 * Flags:
 *   --dry-run         Print what would be deleted, don't actually delete
 *   --nuke-accounts   Also hard-delete *active* ConnectedAccount rows
 *                     (cascade-removes their tokens — you'll need to
 *                     re-OAuth from scratch to use those accounts again).
 *
 * Order of deletes is important — children before parents to satisfy FK
 * constraints, except where we lean on Prisma's cascade rules.
 */
import { prisma } from "@/lib/prisma";

async function main(): Promise<void> {
  const email = process.argv[2]?.toLowerCase();
  const dryRun = process.argv.includes("--dry-run");
  const nukeAccounts = process.argv.includes("--nuke-accounts");

  if (!email) {
    console.error(
      "Usage: reset-local-data.ts EMAIL [--dry-run] [--nuke-accounts]",
    );
    process.exit(1);
  }

  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, email: true },
  });
  if (!user) {
    console.error(`No user with email: ${email}`);
    process.exit(1);
  }

  // Split accounts into two buckets:
  //   - disconnectedAccounts: soft-deleted (disconnectedAt set). Always
  //     hard-delete these — they're "gone" from the user's POV. Their
  //     PlatformPost / EngagementSession children cascade with them.
  //   - activeAccounts: still connected. Default behavior: keep them
  //     (tokens intact for re-use). Wipe their PlatformPost /
  //     EngagementSession history but keep the row. Pass --nuke-accounts
  //     to hard-delete these too.
  const allAccounts = await prisma.connectedAccount.findMany({
    where: { userId: user.id },
    select: {
      id: true,
      platform: true,
      username: true,
      disconnectedAt: true,
    },
  });
  const disconnectedAccounts = allAccounts.filter((a) => a.disconnectedAt);
  const activeAccounts = allAccounts.filter((a) => !a.disconnectedAt);

  const accountsToDelete = nukeAccounts
    ? allAccounts
    : disconnectedAccounts;
  const accountIdsToDelete = accountsToDelete.map((a) => a.id);
  const accountsToKeep = nukeAccounts ? [] : activeAccounts;
  const accountIdsToKeep = accountsToKeep.map((a) => a.id);

  // Count everything first
  const [
    scheduledPostCount,
    videoCount,
    campaignCount,
    platformPostCountFromKept,
    engagementSessionCountFromKept,
    platformPostCountFromDeleted,
    engagementSessionCountFromDeleted,
    unifiedVideoCount,
  ] = await Promise.all([
    prisma.scheduledPost.count({ where: { userId: user.id } }),
    prisma.video.count({ where: { userId: user.id } }),
    prisma.campaign.count({ where: { userId: user.id } }),
    prisma.platformPost.count({
      where: { connectedAccountId: { in: accountIdsToKeep } },
    }),
    prisma.engagementSession.count({
      where: { connectedAccountId: { in: accountIdsToKeep } },
    }),
    prisma.platformPost.count({
      where: { connectedAccountId: { in: accountIdsToDelete } },
    }),
    prisma.engagementSession.count({
      where: { connectedAccountId: { in: accountIdsToDelete } },
    }),
    prisma.unifiedVideo.count({ where: { userId: user.id } }),
  ]);

  console.log(`\n[reset-local-data] target: ${user.email}`);
  console.log(`  active accounts ${nukeAccounts ? "(WILL BE DELETED)" : "kept"}: ${activeAccounts.length}`);
  for (const a of activeAccounts) {
    console.log(`    @${a.username} (${a.platform})`);
  }
  if (disconnectedAccounts.length > 0) {
    console.log(`  disconnected accounts (will be hard-deleted): ${disconnectedAccounts.length}`);
    for (const a of disconnectedAccounts) {
      console.log(`    @${a.username} (${a.platform}) — disconnected ${a.disconnectedAt?.toISOString()}`);
    }
  }
  console.log(`\n[reset-local-data] would delete${dryRun ? " (DRY RUN)" : ""}:`);
  console.log(`  ScheduledPosts:                   ${scheduledPostCount}`);
  console.log(`  Videos:                           ${videoCount}`);
  console.log(`  Campaigns:                        ${campaignCount}`);
  console.log(`  UnifiedVideos:                    ${unifiedVideoCount}`);
  console.log(`  ConnectedAccounts (hard delete):  ${accountIdsToDelete.length}`);
  console.log(`  PlatformPosts (from deleted CAs): ${platformPostCountFromDeleted} (cascade)`);
  console.log(`  PlatformPosts (from kept CAs):    ${platformPostCountFromKept} (explicit delete)`);
  console.log(`  EngagementSessions (deleted CAs): ${engagementSessionCountFromDeleted} (cascade)`);
  console.log(`  EngagementSessions (kept CAs):    ${engagementSessionCountFromKept} (explicit delete)`);

  if (dryRun) {
    console.log("\n[reset-local-data] dry run — no changes made.");
    return;
  }

  await prisma.$transaction(
    async (tx) => {
      // 1. Explicit delete for PlatformPost / EngagementSession on KEPT
      //    accounts (these would survive the ConnectedAccount delete).
      if (accountIdsToKeep.length > 0) {
        await tx.platformPost.deleteMany({
          where: { connectedAccountId: { in: accountIdsToKeep } },
        });
        await tx.engagementSession.deleteMany({
          where: { connectedAccountId: { in: accountIdsToKeep } },
        });
      }

      // 2. Hard-delete the ConnectedAccount rows we're nuking — cascade
      //    handles their PlatformPost, EngagementSession, PostTarget kids.
      if (accountIdsToDelete.length > 0) {
        await tx.connectedAccount.deleteMany({
          where: { id: { in: accountIdsToDelete } },
        });
      }

      // 3. Posts/videos/campaigns owned by the user.
      //    ScheduledPost → cascade PostTarget, PostLog
      //    Video → cascade ScheduledPost
      //    Campaign → SetNull (no cascade)
      await tx.scheduledPost.deleteMany({ where: { userId: user.id } });
      await tx.video.deleteMany({ where: { userId: user.id } });
      await tx.unifiedVideo.deleteMany({ where: { userId: user.id } });
      await tx.campaign.deleteMany({ where: { userId: user.id } });
    },
    { timeout: 120_000 },
  );

  console.log("\n[reset-local-data] ✓ done. Refresh the dashboard / planner.");
  console.log(
    "Note: Instagram / TikTok insights from the Graph API will still show — those are live data from the platforms themselves, not local cache.",
  );
  if (!nukeAccounts && activeAccounts.length > 0) {
    console.log(
      `\nKept ${activeAccounts.length} active connected account(s). Pass --nuke-accounts to remove them too (requires re-OAuth to use again).`,
    );
  }
}

main()
  .catch((err: unknown) => {
    console.error("[reset-local-data] failed:", err);
    process.exit(1);
  })
  .finally(() => {
    void prisma.$disconnect();
  });
