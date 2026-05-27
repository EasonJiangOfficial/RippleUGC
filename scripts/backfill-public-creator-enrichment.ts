/**
 * One-shot backfill: enqueue every un-enriched popular-creator video.
 *
 * Phase 2.3 of the research-agent overhaul ships a continuously-running
 * `worker/popular-creator-enrich.ts` repeatable job that processes batches of
 * 20 every 15 min. For a corpus of N pre-existing videos that adds up
 * quickly, but the admin may want to backfill in bigger chunks immediately
 * after the worker first deploys. This script enqueues a single one-shot job
 * per `MAX_BATCH` IDs, all targeting `popularCreatorEnrichQueue`, so the
 * worker drains them in serial without the operator having to hand-roll the
 * chunking.
 *
 * Side-effects: only enqueues jobs. No DB writes. Safe to re-run — re-runs
 * just produce more jobs that the worker will idempotently no-op on already-
 * enriched rows.
 *
 * Run once with:
 *   npx dotenv -e .env.local -- npx tsx \
 *     scripts/backfill-public-creator-enrichment.ts
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import { popularCreatorEnrichQueue } from "@/lib/queue";

/** Hard cap per enqueued job — matches the worker's batch ceiling. */
const MAX_BATCH = 100;

async function main(): Promise<void> {
  const total = await prisma.publicCreatorVideo.count({
    where: {
      enrichedAt: null,
      creator: { isPopular: true },
    },
  });

  if (total === 0) {
    console.log(
      "[backfill-public-creator-enrichment] Nothing to do — all popular-creator videos are enriched.",
    );
    return;
  }

  console.log(
    `[backfill-public-creator-enrichment] ${total} un-enriched popular-creator video(s) — enqueueing in chunks of ${MAX_BATCH}…`,
  );

  let processed = 0;
  let enqueued = 0;
  let cursor: string | undefined;

  while (processed < total) {
    const rows = await prisma.publicCreatorVideo.findMany({
      where: {
        enrichedAt: null,
        creator: { isPopular: true },
      },
      orderBy: { id: "asc" },
      take: MAX_BATCH,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      select: { id: true },
    });

    if (rows.length === 0) break;

    await popularCreatorEnrichQueue.add(
      "backfill",
      { videoIds: rows.map((r) => r.id), batchSize: rows.length },
      {
        // Use a deterministic-ish job id so re-runs collapse — BullMQ treats
        // an identical jobId as a no-op while the prior job is queued.
        jobId: `backfill-popular-creator-${rows[0].id}`,
      },
    );

    enqueued++;
    processed += rows.length;
    cursor = rows[rows.length - 1].id;

    console.log(
      `[backfill-public-creator-enrichment] Enqueued chunk ${enqueued} (${rows.length} videos) — ${processed}/${total} total`,
    );
  }

  console.log(
    `[backfill-public-creator-enrichment] Done — enqueued ${enqueued} job(s) covering ${processed} video(s).`,
  );
}

main()
  .catch((err) => {
    console.error("[backfill-public-creator-enrichment] FATAL:", err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
