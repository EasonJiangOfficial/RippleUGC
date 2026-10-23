/**
 * Lesson-video transcode worker — the thin BullMQ registration.
 *
 * All decision logic lives in `lib/community/lesson-transcode.ts` (pure) and
 * `lib/community/lesson-transcode-job.ts` (IO, injectable). This file only
 * constructs the `Worker` and wires the real implementations into
 * `LessonTranscodeDeps` — which is the only shape it CAN take, because
 * constructing a `Worker` connects to Redis at import time and makes a module
 * untestable.
 *
 * Registered via a side-effect `require` from worker/index.ts under the
 * `housekeeping` role. NEVER imported by the Next.js app.
 *
 * ## Why `housekeeping` and not `scrape`
 *
 * `scrape` (Inspiration-Scraper) owns the video-mirror pool, which IS
 * user-facing: a creator is watching a spinner with a ~58 s poll ceiling while
 * those jobs run. Saturating that container's CPU with x264 would turn a
 * measured 10 s first-play into a timeout. Nobody is waiting on a lesson
 * transcode — the lesson already plays from its original — so it belongs with
 * the batch work. `housekeeping` also already runs ffmpeg on the same service
 * (the publish path calls `ensureInstagramCompatible`), so this adds no new
 * class of load there; `-threads 2` and `concurrency: 1` bound what it can take.
 */
import { Worker, Job } from "bullmq";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { promises as fsPromises } from "node:fs";
import { lessonTranscodeQueue, type LessonTranscodeJobData } from "@/lib/queue";
import { prisma } from "@/lib/prisma";
import {
  runLessonTranscodeJob,
  type LessonTranscodeDeps,
} from "@/lib/community/lesson-transcode-job";
import {
  downloadToLocalFile,
  uploadLocalFile,
  deleteStorageObject,
} from "@/lib/storage";
import {
  getFfmpegBin,
  getFfprobeBin,
  isMediaDecodeFailure,
} from "@/lib/posting/transcode-for-instagram";
import { getWorkerConnection as getRedisConnection, getQueuePrefix } from "@/lib/redis-connection";
import {
  withWorkerAlerts,
  attachWorkerEventAlerts,
} from "@/lib/alerts/wrappers";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

const execFileAsync = promisify(execFile);

/**
 * Hard ceiling on one ffmpeg run: 2 hours.
 *
 * Sized against the worst legal input — a 5 GB source (the lesson upload cap)
 * at 4K/120fps, decoded and re-encoded on two threads. It exists so a wedged or
 * pathologically slow encode releases the single concurrency slot instead of
 * blocking every other lesson behind it indefinitely. A timeout kill is a
 * RETRYABLE failure by classification (`killed`/`signal` is explicitly not a
 * media verdict), so it retries once and then stamps FAILED — and the lesson
 * has been playing from its original the entire time.
 */
const FFMPEG_TIMEOUT_MS = 2 * 60 * 60 * 1000;

/**
 * The binary resolution, media-verdict classification, and ffprobe invocation
 * are IMPORTED from the Instagram compat transcoder rather than re-implemented.
 * That module's docblock records a real production incident — `spawn ffprobe
 * ENOENT` on a Railpack-built service, which silently skipped every transcode —
 * and the lazy installer-path fallback that fixed it. A second copy of that
 * logic here would be a second place for that bug to come back.
 */
async function probeLocalFile(localPath: string): Promise<unknown> {
  const { stdout } = await execFileAsync(
    await getFfprobeBin(),
    [
      "-v",
      "error",
      "-print_format",
      "json",
      "-show_format",
      "-show_streams",
      localPath,
    ],
    { maxBuffer: 1024 * 1024 },
  );
  return JSON.parse(stdout) as unknown;
}

const deps: LessonTranscodeDeps = {
  readLesson: (lessonId) =>
    prisma.lesson.findUnique({
      where: { id: lessonId },
      select: {
        videoPath: true,
        videoRenditionPath: true,
        videoTranscodeStatus: true,
      },
    }),
  // `updateMany` (not `update`) because the WHERE is a compound predicate, not
  // a unique key — that is the whole point: the database evaluates "still the
  // same video" atomically with the write, so no read-then-write window exists
  // for a concurrent PATCH to slip through.
  updateLessonIfVideoUnchanged: async (lessonId, expectedVideoPath, data) => {
    const res = await prisma.lesson.updateMany({
      where: { id: lessonId, videoPath: expectedVideoPath },
      data,
    });
    return res.count;
  },
  downloadToLocalFile,
  uploadLocalFile,
  deleteStorageObject,
  probe: probeLocalFile,
  runFfmpeg: async (args) => {
    await execFileAsync(await getFfmpegBin(), args, {
      maxBuffer: 4 * 1024 * 1024,
      timeout: FFMPEG_TIMEOUT_MS,
    });
  },
  readHead: async (localPath, bytes) => {
    const handle = await fsPromises.open(localPath, "r");
    try {
      const buf = Buffer.alloc(bytes);
      const { bytesRead } = await handle.read(buf, 0, bytes, 0);
      return buf.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  },
  fileSize: async (localPath) => (await fsPromises.stat(localPath)).size,
  isMediaDecodeFailure,
};

const lessonTranscodeWorker = new Worker<LessonTranscodeJobData>(
  "lesson-transcode",
  withWorkerAlerts<LessonTranscodeJobData, unknown>(
    {
      source: ALERT_SOURCES.LESSON_TRANSCODE,
      code: ALERT_CODES.WORKER_JOB_FAILED,
      buildContext: (job) => ({
        lessonId: job.data.lessonId,
        videoPath: job.data.videoPath,
      }),
    },
    async (job: Job<LessonTranscodeJobData>) => {
      console.log(
        `[lesson-transcode] starting job=${job.id} lesson=${job.data.lessonId}`,
      );
      return runLessonTranscodeJob(
        job.data,
        {
          attemptsMade: job.attemptsMade,
          configuredAttempts: job.opts.attempts,
        },
        deps,
      );
    },
  ),
  {
    connection: getRedisConnection(),
    prefix: getQueuePrefix(),
    // ONE. An encode saturates whatever cores it is given, so a second
    // concurrent job makes both slower rather than doubling throughput, and it
    // doubles peak scratch-disk use — two 5 GB sources plus two renditions is
    // ~20 GB of Railway ephemeral disk, which is a real way to take the whole
    // service down. Serial is also the honest shape for the work: the queue
    // depth is bounded by how often a leader uploads a lesson.
    concurrency: 1,
    // An encode can legitimately run for over an hour. The lock is renewed on a
    // timer independent of the job's async work (ffmpeg runs in a child
    // process, so the event loop stays responsive), but the stall CHECK
    // interval still needs to be generous enough not to reap a healthy long job
    // on a busy tick.
    stalledInterval: 5 * 60 * 1000,
    maxStalledCount: 1,
  },
);

attachWorkerEventAlerts(lessonTranscodeWorker, ALERT_SOURCES.LESSON_TRANSCODE);

lessonTranscodeWorker.on("completed", (job, result) => {
  console.log(`[lesson-transcode] Job ${job.id} completed:`, result);
});

lessonTranscodeWorker.on("failed", (job, err) => {
  console.error(`[lesson-transcode] Job ${job?.id} failed:`, err.message);
});

console.log("[lesson-transcode] Ready — listening for lesson-transcode jobs");

export { lessonTranscodeWorker, lessonTranscodeQueue };
