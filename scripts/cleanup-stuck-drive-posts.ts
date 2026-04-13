/**
 * One-off cleanup: deletes SCHEDULED ScheduledPosts that belong to brand
 * campaigns with requireApproval=true. These were auto-scheduled by the
 * drive-watch worker before the approval fix landed, bypassing brand review.
 *
 * For each stuck post: cancel the BullMQ publish job, delete PostTargets,
 * delete the ScheduledPost. Leaves the underlying Video rows alone so the
 * creator can re-use them if needed.
 *
 * Run:
 *   npx dotenv -e .env.local -- npx tsx scripts/cleanup-stuck-drive-posts.ts
 */
import { prisma } from "../lib/prisma";
import { postQueue } from "../lib/queue";

async function main() {
  const stuck = await prisma.scheduledPost.findMany({
    where: {
      status: "SCHEDULED",
      campaign: {
        brandId: { not: null },
        requireApproval: true,
      },
    },
    select: {
      id: true,
      publishJobId: true,
      scheduledAt: true,
      campaign: { select: { name: true, brandId: true } },
    },
  });

  if (stuck.length === 0) {
    console.log("No stuck posts found.");
    await prisma.$disconnect();
    await postQueue.close();
    return;
  }

  console.log(`Found ${stuck.length} stuck post(s). Cleaning up...`);

  let jobsRemoved = 0;
  let postsDeleted = 0;
  let jobErrors = 0;

  for (const post of stuck) {
    if (post.publishJobId) {
      try {
        const job = await postQueue.getJob(post.publishJobId);
        if (job) {
          await job.remove();
          jobsRemoved++;
        }
      } catch (err) {
        jobErrors++;
        console.warn(
          `[warn] Could not remove job ${post.publishJobId} for post ${post.id}: ${err instanceof Error ? err.message : "unknown"}`,
        );
      }
    }

    await prisma.postTarget.deleteMany({ where: { scheduledPostId: post.id } });
    await prisma.scheduledPost.delete({ where: { id: post.id } }).catch((e) => {
      console.warn(`[warn] Failed to delete post ${post.id}: ${e.message}`);
    });
    postsDeleted++;
  }

  console.log(
    `Cleanup complete. Posts deleted: ${postsDeleted}, jobs removed: ${jobsRemoved}, job errors: ${jobErrors}`,
  );

  await prisma.$disconnect();
  await postQueue.close();
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  await postQueue.close();
  process.exit(1);
});
