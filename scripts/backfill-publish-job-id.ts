/**
 * One-time backfill for Bug 12.
 *
 * Any ScheduledPost that still has `publishJobId = null` predates the
 * stale-job guard and risks being published by an orphan queue job.
 *
 * The worker now refuses to publish rows with null `publishJobId`, so
 * pre-existing rows that are still SCHEDULED would never fire. Stamp
 * them with a sentinel value `legacy-<id>` so:
 *   - They are no longer "null" (the refuse-to-publish branch won't catch them).
 *   - They will still be treated as STALE vs any real job.id coming off the
 *     queue (because job IDs are `post-<postId>-<timestamp>`), so the
 *     mismatch guard fires and aborts safely.
 *   - A follow-up reschedule via PATCH /api/posts/[id] cleanly replaces
 *     the sentinel with a real jobId.
 *
 * Run once with: `npx dotenv -e .env.local -- npx tsx scripts/backfill-publish-job-id.ts`
 *
 * Safe to re-run — updates only rows where publishJobId IS NULL.
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";

async function main(): Promise<void> {
  const legacy = await prisma.scheduledPost.findMany({
    where: { publishJobId: null },
    select: { id: true, status: true, scheduledAt: true },
  });

  if (legacy.length === 0) {
    console.log("[backfill] No rows with null publishJobId — nothing to do.");
    return;
  }

  console.log(`[backfill] Found ${legacy.length} rows with null publishJobId.`);

  let updated = 0;
  for (const row of legacy) {
    await prisma.scheduledPost.update({
      where: { id: row.id },
      data: { publishJobId: `legacy-${row.id}` },
    });
    updated++;
  }

  console.log(`[backfill] Stamped ${updated} legacy rows.`);
}

main()
  .then(() => {
    console.log("[backfill] Done.");
    process.exit(0);
  })
  .catch((err) => {
    console.error("[backfill] FAILED:", err);
    process.exit(1);
  });
