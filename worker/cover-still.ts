/**
 * Boosted-handoff cover still — the thin BullMQ registration.
 *
 * All of the logic is `renderCoverStill` in `lib/posts/cover-render.ts`; the
 * real IO comes from `worker/cover-render.ts`'s `coverStillDeps`, which is the
 * SAME dependency bundle the publish-time crop render already uses. Two
 * entry points, one renderer, one set of ffmpeg/S3 wiring — a second copy is a
 * second place for the `spawn ffprobe ENOENT` class of bug to come back.
 *
 * Registered via a side-effect `require` from worker/index.ts under the
 * `housekeeping` role. NEVER imported by the Next.js app.
 *
 * ## Why housekeeping, and why concurrency 3
 *
 * Identical to `worker/filmstrip.ts`: housekeeping already runs ffmpeg, and the
 * job is ONE seeked single-frame grab that range-reads the source rather than
 * downloading it. Somebody IS waiting on it — a partner who just clicked
 * `cover_url` in the Sheet — so it must not queue behind an hour of x264 the
 * way `lesson-transcode`'s `concurrency: 1` would.
 */
import { Worker, Job } from "bullmq";
import { prisma } from "@/lib/prisma";
import { coverStillQueue, type CoverStillJobData } from "@/lib/queue";
import { renderCoverStill } from "@/lib/posts/cover-render";
import { coverStillDeps } from "./cover-render";
import {
  getWorkerConnection as getRedisConnection,
  getQueuePrefix,
} from "@/lib/redis-connection";

const coverStillWorker = new Worker<CoverStillJobData>(
  "cover-still",
  async (job: Job<CoverStillJobData>) => {
    const video = await prisma.video.findUnique({
      where: { id: job.data.videoId },
      select: {
        id: true,
        userId: true,
        storagePath: true,
        coverFrameMs: true,
        coverCrop: true,
      },
    });
    if (!video) {
      // A deleted video is a TERMINAL answer, not a retryable one. Returning
      // rather than throwing burns no second attempt and leaves no failed job
      // for a partner's refresh to trip over.
      return { ok: false as const, reason: "video-gone" };
    }
    const key = await renderCoverStill(video, coverStillDeps);
    return { ok: true as const, key };
  },
  {
    connection: getRedisConnection(),
    prefix: getQueuePrefix(),
    concurrency: 3,
  },
);

coverStillWorker.on("completed", (job, result) => {
  console.log(`[cover-still] Job ${job.id} completed:`, result);
});

coverStillWorker.on("failed", (job, err) => {
  console.error(`[cover-still] Job ${job?.id} failed:`, err.message);
});

console.log("[cover-still] Ready — listening for cover-still jobs");

export { coverStillWorker, coverStillQueue };
