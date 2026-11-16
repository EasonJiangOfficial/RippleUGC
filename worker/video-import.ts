/**
 * Video-import worker — the thin BullMQ registration for the `video-import`
 * queue (lib/queue.ts). The job itself is worker/video-import-job.ts.
 *
 * Registered via a role-gated side-effect `require` from worker/index.ts under
 * the `scrape` role: an outbound byte fetch, the same class of work as
 * drive-watch and the inspiration video mirror. NEVER imported by the Next app.
 *
 * Concurrency 2: the body streams to a temp file and goes to storage in
 * 16 MiB parts, so a job holds about one part in memory, not the file.
 */
import { Worker, type Job } from "bullmq";
import { randomUUID } from "node:crypto";
import { promises as fsPromises } from "node:fs";
import os from "node:os";
import path from "node:path";
import { prisma } from "@/lib/prisma";
import { deleteStorageObject, uploadLocalFileInParts } from "@/lib/storage";
import { canUploadVideo, incrementUploadCount } from "@/lib/plan";
import { videoImportQueue, VIDEO_IMPORT_QUEUE, type VideoImportJobData } from "@/lib/queue";
import { getWorkerConnection as getRedisConnection, getQueuePrefix } from "@/lib/redis-connection";
import { createVideoAndCountWith, defaultFetch, runVideoImport, toJobError, type VideoImportDeps } from "./video-import-job";

const deps: VideoImportDeps = {
  fetch: defaultFetch,
  findVideo: id => prisma.video.findUnique({ where: { id }, select: { userId: true } }),
  canUpload: canUploadVideo,
  upload: uploadLocalFileInParts,
  deleteObject: deleteStorageObject,
  createVideoAndCount: createVideoAndCountWith(prisma, (userId, tx) => incrementUploadCount(userId, tx)),
  tempFile: () => path.join(os.tmpdir(), `video-import-${randomUUID()}`),
  removeFile: file => fsPromises.rm(file, { force: true }),
};

async function processVideoImport(job: Job<VideoImportJobData>) {
  try {
    return await runVideoImport(job.data, String(job.id), deps);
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
