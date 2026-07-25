/**
 * Inspiration video mirror worker — the background half of lazy play-triggered
 * mirroring.
 *
 * The Next.js play route (app/api/inspiration/video/[id]/play/route.ts) serves
 * playback immediately and enqueues ONE job here. This worker obtains the bytes
 * and PUTs them to S3, then records the object key on the row so every later
 * play is served from S3 with zero RapidAPI cost. See
 * lib/inspiration/video-mirror.ts for the full design rationale and the caps.
 *
 * ## Two byte sources, dispatched on `job.data.strategy`
 *
 * This module used to say "TikTok is untouched — it has no playable media path
 * to mirror." **That is no longer true, and it was never quite the right
 * conclusion.** TikTok inspiration videos now mirror and play like any other:
 *
 *   - `"direct-fetch"` (Instagram, and every job enqueued before `strategy`
 *     existed) — the payload carries a CDN URL the route just verified as alive
 *     and we GET it. Unchanged, byte for byte.
 *   - `"yt-dlp"` (TikTok) — the payload carries the post PAGE url and yt-dlp
 *     downloads the bytes ITSELF, into a temp file we read back.
 *
 * The second one is not a stylistic choice. Measured 2026-07-24 with the pinned
 * prod binary: `yt-dlp --dump-single-json` on a real TikTok post succeeds and
 * hands back a `url`, but a plain `fetch()` of that url returns **HTTP 403 with
 * `content-type: text/html`** — the play address is bound to yt-dlp's own
 * session/headers. So the tempting "resolve, then reuse the existing CDN fetch
 * path" design cannot work at all; the subprocess has to be the downloader.
 * See lib/inspiration/tiktok-video-source.ts.
 *
 * ## Why the Railway worker and not Vercel
 *
 * Same reason `scrapeQueue` runs here: platform CDN fetches from Vercel IPs get
 * blocked, a download of up to 100 MB has no business inside a serverless
 * request with an execution cap, and yt-dlp is a binary that only exists on the
 * Railway image. The user is never waiting on this job.
 *
 * ## Concurrency
 *
 * 2. The unit of work is a bulk byte transfer (download ~1.4–10 MB for TikTok,
 * ~3–15 MB for Instagram, then upload the same), so this is bandwidth-bound,
 * not CPU-bound: a couple of streams in flight keeps the pipe usefully busy
 * while bounding both peak memory (2 x the 100 MB ceiling worst case) and the
 * burst of parallel requests we aim at a single platform CDN host — which is
 * exactly the shape of traffic that gets an IP throttled. Playback never blocks
 * on this queue's depth, so there is no latency argument for going wider.
 *
 * ## Failure bookkeeping
 *
 * On the FINAL failed attempt the row's `videoMirrorAttemptedAt` is stamped, so
 * `shouldEnqueueVideoMirror` stops re-enqueuing a doomed download on every play
 * for the next 24h. On success the key + timestamp are written and the route
 * stops enqueuing entirely. A DB write failure is swallowed — the worst case is
 * a redundant retry later, and throwing would be worse.
 *
 * The ONE exception is a TERMINAL failure (a TikTok photo/slideshow post, which
 * has no video stream at all): the cooldown is stamped immediately and the job
 * RETURNS instead of throwing, so it burns no retries and raises no alert. The
 * decision table lives in lib/inspiration/video-mirror.ts#runVideoMirrorJob,
 * which is where it can actually be tested — constructing a `Worker` connects to
 * Redis at import time, so this file cannot be imported by a test.
 *
 * Registered via side-effect import from worker/index.ts, gated on the `scrape`
 * role (it is a platform-CDN network fetch, same class of work as the scrape
 * worker). NEVER imported by the Next.js app.
 */
import { Worker, Job } from "bullmq";
import { videoMirrorQueue, type VideoMirrorJobData } from "@/lib/queue";
import { prisma } from "@/lib/prisma";
import {
  runVideoMirrorJob,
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
      const { videoId, source } = job.data;
      const strategy = job.data.strategy ?? "direct-fetch";
      console.log(
        `[video-mirror] starting job=${job.id} ${source}/${videoId} (${strategy})`,
      );

      // Dispatch, bookkeeping and the throw/no-throw decision all live in lib/
      // so they are unit-testable — this file cannot be imported by a test.
      // It THROWS on an ambiguous failure (BullMQ retries, alert fires) and
      // RETURNS on a terminal one (photo post — no retries, no alert).
      return runVideoMirrorJob(
        job.data,
        { attemptsMade: job.attemptsMade, configuredAttempts: job.opts.attempts },
        { db: mirrorDb },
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
