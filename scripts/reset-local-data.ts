/**
 * Wipe local post/campaign/video data for a single user.
 *
 * Use when you want a clean slate for a demo or screencast without
 * disconnecting OAuth tokens. Keeps the User row, ConnectedAccount rows
 * (and their access tokens), and brand/team data. Deletes everything
 * that surfaces on the dashboard, planner, and campaigns pages.
 *
 * Insights from graph.instagram.com / TikTok APIs will still render —
 * those come live from the platforms themselves and aren't local.
 *
 * Usage:
 *   npx dotenv -e .env.local -- npx tsx scripts/reset-local-data.ts EMAIL [--dry-run]
 *
 * Examples:
 *   npx dotenv -e .env.local -- npx tsx scripts/reset-local-data.ts \
 *     reviewer@rippleugc.com --dry-run
 *   npx dotenv -e .env.local -- npx tsx scripts/reset-local-data.ts \
 *     reviewer@rippleugc.com
 *
 * Order of deletes is important — children before parents to satisfy FK
 * constraints. Cascading deletes from ConnectedAccount or ScheduledPost
 * would *also* drop child rows, but we keep ConnectedAccount intact.
 */
import { prisma } from "@/lib/prisma";

async function main(): Promise<void> {
  const email = process.argv[2]?.toLowerCase();
  const dryRun = process.argv.includes("--dry-run");

  if (!email) {
    console.error("Usage: reset-local-data.ts EMAIL [--dry-run]");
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

  // Get all ConnectedAccount IDs for this user — we'll wipe PlatformPost
  // rows belonging to them (cascade would only fire if we deleted the
  // ConnectedAccount itself, which we don't want to do).
  const accounts = await prisma.connectedAccount.findMany({
    where: { userId: user.id },
    select: { id: true, platform: true, username: true },
  });
  const accountIds = accounts.map((a) => a.id);

  // Count everything first
  const [
    scheduledPostCount,
    videoCount,
    campaignCount,
    platformPostCount,
    engagementSessionCount,
    unifiedVideoCount,
  ] = await Promise.all([
    prisma.scheduledPost.count({ where: { userId: user.id } }),
    prisma.video.count({ where: { userId: user.id } }),
    prisma.campaign.count({ where: { userId: user.id } }),
    prisma.platformPost.count({
      where: { connectedAccountId: { in: accountIds } },
    }),
    prisma.engagementSession.count({
      where: { connectedAccountId: { in: accountIds } },
    }),
    prisma.unifiedVideo.count({ where: { userId: user.id } }),
  ]);

  console.log(`\n[reset-local-data] target: ${user.email}`);
  console.log(`  connected accounts kept: ${accounts.length}`);
  for (const a of accounts) {
    console.log(`    @${a.username} (${a.platform})`);
  }
  console.log(`\n[reset-local-data] would delete${dryRun ? " (DRY RUN)" : ""}:`);
  console.log(`  ScheduledPosts:      ${scheduledPostCount}`);
  console.log(`  Videos:              ${videoCount}`);
  console.log(`  Campaigns:           ${campaignCount}`);
  console.log(`  PlatformPosts:       ${platformPostCount}`);
  console.log(`  EngagementSessions:  ${engagementSessionCount}`);
  console.log(`  UnifiedVideos:       ${unifiedVideoCount}`);

  if (dryRun) {
    console.log("\n[reset-local-data] dry run — no changes made.");
    return;
  }

  // Order matters for FK constraints.
  await prisma.$transaction(
    async (tx) => {
      // ScheduledPost cascade-deletes PostTarget + PostLog children.
      // Video cascade-deletes ScheduledPost (which in turn cascades PostTarget).
      // Campaign uses SetNull so it just nulls out scheduledPosts.campaignId.
      // PlatformPost has no cascade from Video, so delete it explicitly.
      // EngagementSession has no cascade from Video, so delete it explicitly.

      await tx.platformPost.deleteMany({
        where: { connectedAccountId: { in: accountIds } },
      });

      await tx.engagementSession.deleteMany({
        where: { connectedAccountId: { in: accountIds } },
      });

      // Cascade from ScheduledPost: PostTarget, PostLog
      await tx.scheduledPost.deleteMany({
        where: { userId: user.id },
      });

      // Cascade from Video: any remaining ScheduledPost
      await tx.video.deleteMany({
        where: { userId: user.id },
      });

      await tx.unifiedVideo.deleteMany({
        where: { userId: user.id },
      });

      // Campaigns last — kept until now in case anything FK'd into them.
      await tx.campaign.deleteMany({
        where: { userId: user.id },
      });
    },
    { timeout: 60_000 },
  );

  console.log("\n[reset-local-data] ✓ done. Refresh the dashboard / planner.");
  console.log(
    "Note: Instagram / TikTok insights from the Graph API will still show — those are live data from the platforms themselves, not local cache.",
  );
}

main()
  .catch((err: unknown) => {
    console.error("[reset-local-data] failed:", err);
    process.exit(1);
  })
  .finally(() => {
    void prisma.$disconnect();
  });
