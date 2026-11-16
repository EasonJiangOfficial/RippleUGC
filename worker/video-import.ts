/**
 * Video-import worker — the thin BullMQ registration for the `video-import`
 * queue (lib/queue.ts). The job itself is worker/video-import-job.ts.
 *
 * Registered via a role-gated side-effect `require` from worker/index.ts under
 * the `scrape` role: an outbound byte fetch, the same class of work as
 * drive-watch and the inspiration video mirror. NEVER imported by the Next app.
 *
 * Concurrency 2: each job holds up to 500 MB in memory until the upload.
 */
import { Worker, type Job } from "bullmq";
import { createId } from "@paralleldrive/cuid2";
import { prisma } from "@/lib/prisma";
import { uploadBuffer } from "@/lib/storage";
import { canUploadVideo, incrementUploadCount } from "@/lib/plan";
import { videoImportQueue, VIDEO_IMPORT_QUEUE, type VideoImportJobData } from "@/lib/queue";
import { getWorkerConnection as getRedisConnection, getQueuePrefix } from "@/lib/redis-connection";
import { defaultFetch, runVideoImport, toJobError, type VideoImportDeps } from "./video-import-job";

const deps: VideoImportDeps = {
  fetch: defaultFetch,
  canUpload: canUploadVideo,
  upload: uploadBuffer,
  createVideo: async data => { await prisma.video.create({ data }); },
  incrementUploadCount,
  newId: createId,
};

async function processVideoImport(job: Job<VideoImportJobData>) {
  try {
    return await runVideoImport(job.data, deps);
  } catch (error) {
    throw toJobError(error, job.id);
  }
}

const videoImportWorker = new Worker<VideoImportJobData>(VIDEO_IMPORT_QUEUE, processVideoImport, {
  connection: getRedisConnection(),
  prefix: getQueuePrefix(),
  concurrency: 2,
});

videoImportWorker.on("completed", (job, result) => {
  console.log(`[video-import] Job ${job.id} completed: video=${(result as { videoId?: string })?.videoId}`);
});
videoImportWorker.on("failed", (job, err) => {
  console.error(`[video-import] Job ${job?.id} failed (attempt ${job?.attemptsMade}):`, err.message);
});

console.log("[video-import] Ready — listening for video-import jobs");

export { videoImportWorker, videoImportQueue };
