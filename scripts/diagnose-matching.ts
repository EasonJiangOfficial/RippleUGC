/**
 * Read-only diagnostic for the cross-platform video matching pipeline.
 *
 * Usage:
 *   npx dotenv -e .env.local -- npx tsx scripts/diagnose-matching.ts <email>
 *
 * Reports for the given user:
 *   - # of PlatformPost rows
 *   - # missing mediaUrl (can't be hashed)
 *   - # with PlatformPostHash row (already hashed)
 *   - # with hashFailed = true
 *   - # of UnifiedVideo + UnifiedVideoLink rows (= matched groups)
 *   - # of unlinked PlatformPosts (= still standalone)
 *   - Sample of recent IG and TikTok captions for manual inspection
 */
import { PrismaClient } from "@prisma/client";
import { boundedDatasourcesFromEnv } from "@/lib/prisma-pool-bound";

const prisma = new PrismaClient(boundedDatasourcesFromEnv());

async function main() {
  const email = process.argv[2];
  if (!email) {
    console.error("Usage: npx tsx scripts/diagnose-matching.ts <email>");
    process.exit(1);
  }

  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, email: true, plan: true, adminRole: true },
  });
  if (!user) {
    console.error(`No user with email ${email}`);
    process.exit(1);
  }

  console.log(`\n=== User: ${user.email} (${user.id})  plan=${user.plan} role=${user.adminRole}\n`);

  // ConnectedAccount summary
  const accounts = await prisma.connectedAccount.findMany({
    where: { userId: user.id, disconnectedAt: null },
    select: { id: true, platform: true, username: true, provider: true, campaignId: true, tokenExpiresAt: true },
  });
  console.log(`ConnectedAccount rows (active): ${accounts.length}`);
  for (const a of accounts) {
    console.log(`  - ${a.platform} @${a.username}  provider=${a.provider}  campaign=${a.campaignId ?? "-"}  tokenExpiresAt=${a.tokenExpiresAt ?? "null"}`);
  }

  // PlatformPost totals
  const totalPosts = await prisma.platformPost.count({
    where: { connectedAccount: { userId: user.id, disconnectedAt: null } },
  });
  const missingMedia = await prisma.platformPost.count({
    where: {
      connectedAccount: { userId: user.id, disconnectedAt: null },
      mediaUrl: null,
    },
  });
  const withHash = await prisma.platformPost.count({
    where: {
      connectedAccount: { userId: user.id, disconnectedAt: null },
      hash: { isNot: null },
    },
  });
  const hashFailed = await prisma.platformPostHash.count({
    where: {
      platformPost: { connectedAccount: { userId: user.id, disconnectedAt: null } },
      hashFailed: true,
    },
  });
  const unlinkedPosts = await prisma.platformPost.count({
    where: {
      connectedAccount: { userId: user.id, disconnectedAt: null },
      unifiedVideoLink: null,
    },
  });

  console.log(`\nPlatformPost summary:`);
  console.log(`  Total:                  ${totalPosts}`);
  console.log(`  Missing mediaUrl:       ${missingMedia}  (can't be hashed if null)`);
  console.log(`  Already has hash row:   ${withHash}`);
  console.log(`  Hash failed:            ${hashFailed}`);
  console.log(`  NOT linked to UnifiedVideo (standalone): ${unlinkedPosts}`);

  // UnifiedVideo totals
  const unifiedCount = await prisma.unifiedVideo.count({
    where: { userId: user.id },
  });
  const linkCount = await prisma.unifiedVideoLink.count({
    where: { unifiedVideo: { userId: user.id } },
  });
  console.log(`\nUnifiedVideo: ${unifiedCount}  (one row per matched group)`);
  console.log(`UnifiedVideoLink: ${linkCount}  (one row per PlatformPost in a group)`);

  // Sample posts per platform — useful to manually spot pairs
  const igSample = await prisma.platformPost.findMany({
    where: {
      connectedAccount: { userId: user.id, disconnectedAt: null, platform: "INSTAGRAM" },
    },
    select: { id: true, caption: true, mediaUrl: true, postedAt: true, platformPostId: true, unifiedVideoLink: { select: { unifiedVideoId: true } } },
    orderBy: { postedAt: "desc" },
    take: 5,
  });
  const ttSample = await prisma.platformPost.findMany({
    where: {
      connectedAccount: { userId: user.id, disconnectedAt: null, platform: "TIKTOK" },
    },
    select: { id: true, caption: true, mediaUrl: true, postedAt: true, platformPostId: true, unifiedVideoLink: { select: { unifiedVideoId: true } } },
    orderBy: { postedAt: "desc" },
    take: 5,
  });

  console.log(`\n--- 5 most recent INSTAGRAM posts ---`);
  for (const p of igSample) {
    console.log(`  ${p.postedAt.toISOString()}  hasMedia=${!!p.mediaUrl}  unified=${p.unifiedVideoLink?.unifiedVideoId ?? "-"}  caption="${(p.caption ?? "").slice(0, 60)}"`);
  }
  console.log(`\n--- 5 most recent TIKTOK posts ---`);
  for (const p of ttSample) {
    console.log(`  ${p.postedAt.toISOString()}  hasMedia=${!!p.mediaUrl}  unified=${p.unifiedVideoLink?.unifiedVideoId ?? "-"}  caption="${(p.caption ?? "").slice(0, 60)}"`);
  }

  // Interpretation hint
  console.log(`\n=== Interpretation ===`);
  if (totalPosts === 0) {
    console.log(`  PFM sync hasn't populated any posts yet. Check sync-from-pfm logs.`);
  } else if (missingMedia / Math.max(totalPosts, 1) > 0.5) {
    console.log(`  Most posts lack mediaUrl → hash matching can't run. PFM feed item shape mismatch likely.`);
  } else if (withHash < totalPosts * 0.5) {
    console.log(`  Many posts not yet hashed → match worker hasn't processed yet (or is failing). Check Railway worker logs.`);
  } else if (unifiedCount === 0 && totalPosts > 0) {
    console.log(`  Posts are hashed but no UnifiedVideo groups created → no matches found, or matchByHash isn't running.`);
  } else if (linkCount < totalPosts) {
    console.log(`  Some posts grouped, some standalone — partial matching. Expected if videos aren't actually duplicates.`);
  } else {
    console.log(`  Looks healthy.`);
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
