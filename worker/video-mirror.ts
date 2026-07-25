/**
 * Inspiration video mirror worker — the background half of lazy play-triggered
 * mirroring.
 *
 * The Next.js play route (app/api/inspiration/video/[id]/play/route.ts) resolves
 * a live Instagram CDN URL, redirects the user to it immediately, and enqueues
 * ONE job here carrying that URL. This worker downloads the bytes and PUTs them
 * to S3, then records the object key on the row so every later play is served
 * from S3 with zero RapidAPI cost. See lib/inspiration/video-mirror.ts for the
 * full design rationale and the caps.
 *
 * ## Why the Railway worker and not Vercel
 *
 * Same reason `scrapeQueue` runs here: Instagram CDN fetches from Vercel IPs get
 * blocked, and a download of up to 100 MB has no business inside a serverless
 * request with an execution cap. The user is never waiting on this job.
 *
 * ## Concurrency
 *
 * 2. The unit of work is a bulk byte transfer (download ~3–15 MB, then upload
 * the same), so this is bandwidth-bound, not CPU-bound: a couple of streams in
 * flight keeps the pipe usefully busy while bounding both peak memory (2 x the
 * 100 MB ceiling worst case) and the burst of parallel requests we aim at a
 * single Instagram CDN host — which is exactly the shape of traffic that gets
 * an IP throttled. Playback never blocks on this queue's depth, so there is no
 * latency argument for going wider.
 *
 * ## Failure bookkeeping
 *
 * On the FINAL failed attempt the row's `videoMirrorAttemptedAt` is stamped, so
 * `shouldEnqueueVideoMirror` stops re-enqueuing a doomed download on every play
 * for the next 24h. On success the key + timestamp are written and the route
 * stops enqueuing entirely. A DB write failure here is swallowed — the worst
 * case is a redundant retry later, and throwing would be worse.
 *
 * Registered via side-effect import from worker/index.ts, gated on the `scrape`
 * role (it is a platform-CDN network fetch, same class of work as the scrape
 * worker). NEVER imported by the Next.js app.
 */
import { Worker, Job } from "bullmq";
import { videoMirrorQueue, type VideoMirrorJobData } from "@/lib/queue";
import { prisma } from "@/lib/prisma";
import {
  mirrorVideoToStorage,
  recordVideoMirrorOutcome,
  isFinalMirrorAttempt,
  type VideoMirrorDb,
} from "@/lib/inspiration/video-mirror";
import { getWorkerConnection as getRedisConnection } from "@/lib/redis-connection";
import {
  withWorkerAlerts,
  attachWorkerEventAlerts,
} from "@/lib/alerts/wrappers";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

/**
 * Prisma, narrowed to the structural seam `recordVideoMirrorOutcome` needs.
 * The bookkeeping itself lives in lib/ so the table dispatch is unit-testable
 * (this module cannot be imported in a test — constructing a Worker connects
 * to Redis at import time).
 */
const mirrorDb = prisma as unknown as VideoMirrorDb;

const videoMirrorWorker = new Worker<VideoMirrorJobData>(
  "inspiration-video-mirror",
  withWorkerAlerts<VideoMirrorJobData, unknown>(
    {
      source: ALERT_SOURCES.VIDEO_MIRROR,
      code: ALERT_CODES.WORKER_JOB_FAILED,
      buildContext: (job) => ({
        videoId: job.data.videoId,
        source: job.data.source,
      }),
    },
    async (job: Job<VideoMirrorJobData>) => {
      const { videoId, source, sourceUrl } = job.data;
      console.log(`[video-mirror] starting job=${job.id} ${source}/${videoId}`);

      const result = await mirrorVideoToStorage(source, videoId, sourceUrl);

      if (result.status === "mirrored") {
        await recordVideoMirrorOutcome(
          source,
          videoId,
          { status: "mirrored", key: result.key },
          mirrorDb,
        );
        return { status: "mirrored", key: result.key, bytes: result.bytes };
      }

      // Only stamp the cooldown once BullMQ has exhausted its retries —
      // otherwise a transient blip on attempt 1 would suppress the attempt-2
      // retry's own bookkeeping and look like a permanent failure.
      if (isFinalMirrorAttempt(job.attemptsMade, job.opts.attempts)) {
        await recordVideoMirrorOutcome(source, videoId, { status: "failed" }, mirrorDb);
      }

      // Throw so BullMQ records the failure + retries. Playback is unaffected
      // either way: the route already served the video from the CDN URL.
      throw new Error(
        `video mirror failed for ${source}/${videoId}: ${result.reason}${
          result.detail ? ` (${result.detail})` : ""
        }`,
      );
    },
  ),
  {
    connection: getRedisConnection(),
    // Bandwidth-bound byte copying — see the module doc.
    concurrency: 2,
    // A 100 MB download + upload at the 60s fetch timeout leaves plenty of
    // headroom inside a 5 min stall window.
    stalledInterval: 5 * 60 * 1000,
    maxStalledCount: 1,
  },
);

attachWorkerEventAlerts(videoMirrorWorker, ALERT_SOURCES.VIDEO_MIRROR);

videoMirrorWorker.on("completed", (job) => {
  console.log(`[video-mirror] Job ${job.id} completed`);
});

videoMirrorWorker.on("failed", (job, err) => {
  console.error(`[video-mirror] Job ${job?.id} failed:`, err.message);
});

console.log(
  "[video-mirror] Ready — listening for inspiration-video-mirror jobs",
);

export { videoMirrorWorker, videoMirrorQueue };
