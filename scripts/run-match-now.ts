/**
 * One-shot: run the matching pipeline directly (bypassing BullMQ).
 *
 * Usage:
 *   npx dotenv -e .env.local -- npx tsx scripts/run-match-now.ts <email>
 *
 * Tells us whether matching CAN run end-to-end, independent of whether the
 * Railway worker is alive and processing the queue.
 */
import { PrismaClient } from "@prisma/client";
import { boundedDatasourcesFromEnv } from "@/lib/prisma-pool-bound";
import { generateHashes } from "@/lib/matching/hash";
import { matchByHash } from "@/lib/matching/match";
import { matchByCaption } from "@/lib/matching/caption-match";
import { linkFromScheduledPosts } from "@/lib/matching/link-scheduled";

const prisma = new PrismaClient(boundedDatasourcesFromEnv());

async function main() {
  const email = process.argv[2];
  if (!email) {
    console.error("Usage: npx tsx scripts/run-match-now.ts <email>");
    process.exit(1);
  }

  const user = await prisma.user.findUnique({ where: { email }, select: { id: true, email: true } });
  if (!user) {
    console.error(`No user with email ${email}`);
    process.exit(1);
  }

  console.log(`Running match pipeline for ${user.email} (${user.id})\n`);

  console.log("Step 1: generateHashes …");
  const t1 = Date.now();
  const hashRes = await generateHashes(user.id, {});
  console.log(`  → hashed=${hashRes.hashed}  failed=${hashRes.failed}  (${Date.now() - t1}ms)\n`);

  console.log("Step 2: matchByHash …");
  const t2 = Date.now();
  const matchRes = await matchByHash(user.id);
  console.log(`  → groupsCreated=${matchRes.groupsCreated}  linksCreated=${matchRes.linksCreated}  groupsMerged=${matchRes.groupsMerged}  (${Date.now() - t2}ms)\n`);

  console.log("Step 2b: matchByCaption (catches pairs hash misses) …");
  const t2b = Date.now();
  const captionRes = await matchByCaption(user.id);
  console.log(`  → groupsCreated=${captionRes.groupsCreated}  linksCreated=${captionRes.linksCreated}  (${Date.now() - t2b}ms)\n`);

  console.log("Step 3: linkFromScheduledPosts …");
  const t3 = Date.now();
  const linkRes = await linkFromScheduledPosts(user.id);
  console.log(`  → groupsCreated=${linkRes.groupsCreated}  linksCreated=${linkRes.linksCreated}  (${Date.now() - t3}ms)\n`);

  const unifiedTotal = await prisma.unifiedVideo.count({ where: { userId: user.id } });
  const unlinked = await prisma.platformPost.count({
    where: {
      connectedAccount: { userId: user.id, disconnectedAt: null },
      unifiedVideoLink: null,
    },
  });
  console.log(`\nFinal state:`);
  console.log(`  UnifiedVideo groups: ${unifiedTotal}`);
  console.log(`  Unlinked PlatformPosts: ${unlinked}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
