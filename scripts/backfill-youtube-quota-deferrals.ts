/**
 * One-off: queue YouTube targets that failed on the daily upload quota BEFORE
 * lib/posts/youtube-quota-defer.ts shipped, so they go out on their own after
 * the next midnight-Pacific reset instead of waiting for a manual Retry.
 *
 * Dry run by default. `--apply` writes `autoRetryAt` through the same
 * idempotent scheduler the publish paths use (still-FAILED PFM targets only,
 * inside the 3-day window). The worker's auto-retry sweep does the rest.
 *
 *   railway run ... -- npx tsx scripts/backfill-youtube-quota-deferrals.ts [--apply]
 */
import { prisma } from "@/lib/prisma";
import { isYouTubeUploadQuotaError } from "@/lib/posts/failure-summary";
import { scheduleYouTubeQuotaDeferral } from "@/lib/posts/youtube-quota-defer";

async function main() {
  const apply = process.argv.includes("--apply");
  const since = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
  const targets = await prisma.postTarget.findMany({
    where: {
      status: "FAILED",
      autoRetryAt: null,
      connectedAccount: { platform: "YOUTUBE", provider: "POST_FOR_ME" },
      scheduledPost: { scheduledAt: { gte: since } },
    },
    select: {
      id: true,
      scheduledPostId: true,
      connectedAccount: { select: { username: true } },
    },
  });
  for (const t of targets) {
    // The newest ERROR line naming THIS account decides the failure class.
    const last = await prisma.postLog.findFirst({
      where: {
        scheduledPostId: t.scheduledPostId,
        level: "ERROR",
        message: { contains: `@${t.connectedAccount.username}` },
      },
      orderBy: { createdAt: "desc" },
      select: { message: true },
    });
    if (!last || !isYouTubeUploadQuotaError(last.message)) continue;
    if (!apply) {
      console.log(`would defer target ${t.id} (post ${t.scheduledPostId})`);
      continue;
    }
    const r = await scheduleYouTubeQuotaDeferral(t.id);
    console.log(`target ${t.id}: scheduled=${r.scheduled} nextAt=${r.nextAt?.toISOString() ?? "-"} exhausted=${r.exhausted}`);
  }
}

main().finally(() => prisma.$disconnect());
