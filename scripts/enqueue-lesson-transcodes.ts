/**
 * Backfill: enqueue web-rendition transcodes for lesson videos that already
 * exist.
 *
 * ⚠️ NOT RUN. Written, described in the PR, and left for the owner to trigger.
 * It writes to the `lesson-transcode` BullMQ queue, which causes a Railway
 * worker to download production objects and burn real CPU — that is an owner
 * decision, not an agent one.
 *
 * ## What it does
 *
 * Selects lessons that have a `videoPath` but no rendition and no terminal
 * transcode verdict, and enqueues one job each. It is safe to run repeatedly:
 * the deterministic job id (`lessonTranscodeJobId`) collapses a re-run into the
 * jobs already queued, and the worker re-reads each row and discards anything
 * that has since been transcoded.
 *
 * ## Selection
 *
 *   videoPath IS NOT NULL
 *   AND videoRenditionPath IS NULL
 *   AND videoTranscodeStatus IN (NULL, 'PENDING')      ← default
 *
 * NULL is every lesson that predates the transcoder. PENDING is a lesson whose
 * enqueue was dropped (a Redis blip during the PATCH — `enqueueLessonTranscode`
 * fails open by design). FAILED and SKIPPED are deliberately EXCLUDED: both are
 * verdicts we already reached, and re-running them would spend an hour of x264
 * per lesson to reach the same one. `--include-failed` overrides that for the
 * case where the failure was environmental (a bad ffmpeg build) rather than the
 * media.
 *
 * ## Usage
 *
 *   npx tsx scripts/enqueue-lesson-transcodes.ts                  # DRY RUN, prints the plan
 *   npx tsx scripts/enqueue-lesson-transcodes.ts --apply          # actually enqueue
 *   npx tsx scripts/enqueue-lesson-transcodes.ts --apply --limit 5
 *   npx tsx scripts/enqueue-lesson-transcodes.ts --apply --brand <brandId>
 *   npx tsx scripts/enqueue-lesson-transcodes.ts --apply --include-failed
 *
 * DRY RUN IS THE DEFAULT and `--limit` defaults to 25, so the worst outcome of
 * a mistyped invocation is 25 transcodes, not the whole library. The dry run
 * touches nothing: it reads rows and prints them.
 *
 * ## Expected effect (why this is worth running)
 *
 * The owner's own lessons measured 2.55 GB at 3600x2026/120fps for ten minutes
 * of talking head. Three re-encoded by hand went 6.32 GB → 226 MB (28x) with no
 * visible quality loss. Every student streaming a lesson today pays the full
 * original in egress, every time.
 */
import type { LessonTranscodeStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { enqueueLessonTranscode, lessonTranscodeJobId } from "@/lib/queue";

function flag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function option(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const apply = flag("apply");
  const includeFailed = flag("include-failed");
  const limit = Number(option("limit") ?? 25);
  const brandId = option("brand");

  if (!Number.isFinite(limit) || limit <= 0) {
    console.error("--limit must be a positive number");
    process.exit(1);
  }

  // `IS NULL OR IN (...)` — spelled as an explicit OR because Prisma's `in`
  // cannot carry the NULL arm, and NULL (every pre-transcoder lesson) is the
  // arm this script exists for.
  const retryableStatuses: LessonTranscodeStatus[] = includeFailed
    ? ["PENDING", "FAILED"]
    : ["PENDING"];

  const all = await prisma.lesson.findMany({
    where: {
      videoPath: { not: null },
      videoRenditionPath: null,
      OR: [
        { videoTranscodeStatus: null },
        { videoTranscodeStatus: { in: retryableStatuses } },
      ],
      ...(brandId ? { module: { course: { brandId } } } : {}),
    },
    select: {
      id: true,
      title: true,
      videoPath: true,
      videoTranscodeStatus: true,
    },
    orderBy: { createdAt: "asc" },
    take: limit,
  });

  console.log(
    `${apply ? "ENQUEUEING" : "DRY RUN —"} ${all.length} lesson(s)` +
      `${brandId ? ` in brand ${brandId}` : ""} (limit ${limit}, includeFailed=${includeFailed})`,
  );

  for (const lesson of all) {
    const jobId = lessonTranscodeJobId(lesson.id, lesson.videoPath!);
    console.log(
      `  ${lesson.id}  status=${lesson.videoTranscodeStatus ?? "NULL"}  ${lesson.videoPath}  job=${jobId}  "${lesson.title}"`,
    );
    if (apply) {
      const ok = await enqueueLessonTranscode({
        lessonId: lesson.id,
        videoPath: lesson.videoPath!,
      });
      if (!ok) console.warn(`    ! enqueue not confirmed for ${lesson.id}`);
    }
  }

  if (!apply) {
    console.log("\nNothing was enqueued. Re-run with --apply to act.");
  }
  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
