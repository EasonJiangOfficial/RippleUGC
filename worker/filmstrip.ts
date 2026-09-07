/**
 * Cover-filmstrip worker — the thin BullMQ registration.
 *
 * All of the logic lives in `lib/posts/filmstrip.ts` (pure helpers + an
 * IO-injectable job core). This file only constructs the `Worker` and wires
 * the real implementations in, which is the only shape it CAN take: building a
 * `Worker` connects to Redis at import time and would make the module
 * untestable.
 *
 * Registered via a side-effect `require` from worker/index.ts under the
 * `housekeeping` role. NEVER imported by the Next.js app.
 *
 * ## Why `housekeeping`, and why concurrency is not 1
 *
 * `housekeeping` already runs ffmpeg (the publish path's
 * `ensureInstagramCompatible`, and `lesson-transcode`), so this adds no new
 * class of load or new binary to a service.
 *
 * But unlike a lesson transcode, a creator IS standing in front of this one
 * watching a spinner in the cover picker, and the job is light: 48 seeked
 * single-frame grabs that RANGE-READ the source rather than downloading it.
 * `lesson-transcode`'s `concurrency: 1` is right for an hour of x264 and wrong
 * here — it would put one creator's picker behind another's. THREE, so a
 * handful of people can open the picker at once without this ever rivalling an
 * encode for the container's cores.
 */
import { Worker, Job } from "bullmq";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promises as fsPromises } from "node:fs";
import { filmstripQueue } from "@/lib/queue";
import { prisma } from "@/lib/prisma";
import {
  runFilmstripJob,
  buildProbeArgs,
  type FilmstripDeps,
  type FilmstripJobData,
} from "@/lib/posts/filmstrip";
import { createSignedDownloadUrl, uploadLocalFile } from "@/lib/storage";
import { getFfmpegBin, getFfprobeBin } from "@/lib/posting/transcode-for-instagram";
import {
  getWorkerConnection as getRedisConnection,
  getQueuePrefix,
} from "@/lib/redis-connection";

const execFileAsync = promisify(execFile);

/**
 * Hard ceiling on ONE ffmpeg run: 60 seconds.
 *
 * A seeked single-frame grab is a second or two even on a multi-GB source, so
 * a minute means the read is wedged rather than slow. Short on purpose: this
 * job has a creator waiting on it, and a hung range read must give the slot
 * back rather than hold the picker open.
 */
const FFMPEG_TIMEOUT_MS = 60_000;

/**
 * How long the signed source URL must stay valid. Every one of the ~49 ffmpeg
 * runs re-opens it, and the last one starts after the first 48 have finished,
 * so this covers the WHOLE job and not one read. An expiry mid-job surfaces as
 * a throw, which is classified retryable — correct, but a wasted attempt.
 */
const SOURCE_URL_TTL_SEC = 30 * 60;

/**
 * The ffmpeg/ffprobe binaries are resolved through the Instagram compat
 * transcoder's lazy resolver rather than re-derived here. That module's
 * docblock records the real `spawn ffprobe ENOENT` incident on a Railpack-built
 * service and the env-override → installer-path → bare-name order that fixed
 * it. A second copy of that logic is a second place for that bug to return.
 */
const deps: FilmstripDeps = {
  readVideo: (videoId) =>
    prisma.video.findUnique({
      where: { id: videoId },
      select: { userId: true, storagePath: true, durationSec: true },
    }),
  signUrl: (storagePath) => createSignedDownloadUrl(storagePath, SOURCE_URL_TTL_SEC),
  probe: async (url) => {
    const { stdout } = await execFileAsync(await getFfprobeBin(), buildProbeArgs(url), {
      maxBuffer: 1024 * 1024,
      timeout: FFMPEG_TIMEOUT_MS,
    });
    return JSON.parse(stdout) as unknown;
  },
  runFfmpeg: async (args) => {
    await execFileAsync(await getFfmpegBin(), args, {
      maxBuffer: 4 * 1024 * 1024,
      timeout: FFMPEG_TIMEOUT_MS,
    });
  },
  uploadLocalFile,
  setDurationSec: async (videoId, seconds) => {
    // `select: { id: true }` and not the default. A bare `update` RETURNINGs
    // every scalar on Video, so it fails on any column the running database
    // has not been migrated to yet — which is a strictly worse way to lose a
    // finished filmstrip than not writing the duration at all.
    await prisma.video.update({
      where: { id: videoId },
      data: { durationSec: seconds },
      select: { id: true },
    });
  },
  makeTempDir: () =>
    fsPromises.mkdtemp(join(tmpdir(), `filmstrip-${randomUUID()}-`)),
  removeTempDir: (dir) => fsPromises.rm(dir, { recursive: true, force: true }),
  joinPath: join,
};

const filmstripWorker = new Worker<FilmstripJobData>(
  "video-filmstrip",
  async (job: Job<FilmstripJobData>) => {
    console.log(`[filmstrip] starting job=${job.id} video=${job.data.videoId}`);
    return runFilmstripJob(job.data, deps);
  },
  {
    connection: getRedisConnection(),
    prefix: getQueuePrefix(),
    concurrency: 3,
  },
);

filmstripWorker.on("completed", (job, result) => {
  console.log(`[filmstrip] Job ${job.id} completed:`, result);
});

filmstripWorker.on("failed", (job, err) => {
  console.error(`[filmstrip] Job ${job?.id} failed:`, err.message);
});

console.log("[filmstrip] Ready — listening for video-filmstrip jobs");

export { filmstripWorker, filmstripQueue };
