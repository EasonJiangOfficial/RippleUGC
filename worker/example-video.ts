/**
 * Example-video worker — processes "fetch-example-video" jobs.
 *
 * For each TrendingFormatExampleVideo, fetches metadata from the pasted post
 * URL (oEmbed → yt-dlp), mirrors the thumbnail to S3 for durability (platform
 * CDN thumbnails expire), and sets fetchStatus to OK / FAILED.
 *
 * Runs on the Railway worker (registered from worker/index.ts) to avoid
 * Vercel IP blocks. Wired into the worker process via a side-effect import.
 */
import { execSync } from "child_process";
import { Worker, Job } from "bullmq";
import { prisma } from "@/lib/prisma";
import { fetchSingleVideo } from "@/lib/scrape/fetch-single-video";
import {
  mirrorThumbnails,
  thumbnailMirrorFields,
} from "@/lib/inspiration/thumbnail-mirror";
import type { ExampleVideoJobData } from "@/lib/queue";
import { getWorkerConnection as getRedisConnection, getQueuePrefix } from "@/lib/redis-connection";
import {
  withWorkerAlerts,
  attachWorkerEventAlerts,
} from "@/lib/alerts/wrappers";
import { ALERT_SOURCES } from "@/lib/alerts/registry";

/**
 * Ensure yt-dlp is on PATH for the fallback metadata path
 * (RapidAPI is the primary; yt-dlp is the safety net when RapidAPI is
 * unavailable or returns nothing usable).
 *
 * PINNED per owner decision 2026-07-11 (see worker/scrape.ts for the full
 * rationale + trade-off note — same YT_DLP_VERSION, kept in sync manually).
 * This install is install-if-absent only (no daily self-update), so pinning
 * here is just the version constant below — nothing else changes.
 *
 * Mirrors the install pattern from worker/scrape.ts: idempotent — if yt-dlp
 * is already present (dev env, etc.) this is a no-op. Failure is non-fatal —
 * example-video jobs continue to work via RapidAPI; only the fallback path
 * is degraded.
 */
const YT_DLP_VERSION = "2026.08.19"; // pinned yt-dlp release — MUST match worker/scrape.ts (guarded by __tests__/yt-dlp-pin-sync-guard.test.ts); latest stable, checked 2026-08-21: https://github.com/yt-dlp/yt-dlp/releases/tag/2026.08.19
const YT_DLP_URL = `https://github.com/yt-dlp/yt-dlp/releases/download/${YT_DLP_VERSION}/yt-dlp`;

function ensureYtDlpInstalled(): void {
  try {
    execSync("which yt-dlp", { stdio: "ignore" });
    console.log("[example-video] yt-dlp found on PATH");
    return;
  } catch {
    // Not on PATH — try to install.
  }
  console.log(`[example-video] Installing yt-dlp ${YT_DLP_VERSION}...`);
  try {
    execSync(
      `curl --fail --location --max-time 30 ${YT_DLP_URL} -o /usr/local/bin/yt-dlp && chmod +x /usr/local/bin/yt-dlp`,
      { stdio: "inherit" },
    );
    console.log(
      `[example-video] yt-dlp ${YT_DLP_VERSION} installed to /usr/local/bin ✓`,
    );
  } catch {
    try {
      execSync(
        `curl --fail --location --max-time 30 ${YT_DLP_URL} -o /tmp/yt-dlp && chmod +x /tmp/yt-dlp`,
        { stdio: "inherit" },
      );
      process.env.PATH = `/tmp:${process.env.PATH}`;
      console.log(
        `[example-video] yt-dlp ${YT_DLP_VERSION} installed to /tmp ✓`,
      );
    } catch {
      console.warn(
        "[example-video] Could not install yt-dlp — fallback metadata path disabled, relying on RapidAPI",
      );
    }
  }
}

ensureYtDlpInstalled();


const exampleVideoWorker = new Worker<ExampleVideoJobData>(
  "fetch-example-video",
  withWorkerAlerts<ExampleVideoJobData, void>(
    {
      source: ALERT_SOURCES.EXAMPLE_VIDEO,
      buildContext: (job) => ({ exampleVideoId: job.data.exampleVideoId }),
    },
    async (job: Job<ExampleVideoJobData>) => {
    const { exampleVideoId } = job.data;
    console.log(`[example-video] Processing ${exampleVideoId}`);

    const video = await prisma.trendingFormatExampleVideo.findUnique({
      where: { id: exampleVideoId },
      select: { id: true, postUrl: true },
    });
    if (!video) {
      console.log(`[example-video] ${exampleVideoId} not found — skipping`);
      return;
    }

    try {
      const meta = await fetchSingleVideo(video.postUrl);
      const [thumbnail] = await mirrorThumbnails([
        { key: exampleVideoId, url: meta.thumbnailUrl },
      ]);

      await prisma.trendingFormatExampleVideo.update({
        where: { id: exampleVideoId },
        data: {
          platform: meta.platform,
          platformVideoId: meta.platformVideoId,
          caption: meta.caption,
          ...thumbnailMirrorFields(thumbnail),
          viewCount: meta.viewCount,
          likeCount: meta.likeCount,
          commentCount: meta.commentCount,
          postedAt: meta.postedAt,
          fetchStatus: "OK",
          fetchError: null,
        },
      });
      console.log(`[example-video] ${exampleVideoId} OK (${meta.platform})`);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      // Only persist a terminal FAILED status on the FINAL retry attempt.
      // The queue is configured with attempts > 1 (see lib/queue.ts), so a
      // non-final failure must keep the row in PENDING — otherwise the admin
      // UI's live-status detector sees a transient retry as a terminal
      // failure, fires a phantom "Failed to scrape" toast, then suppresses
      // the eventual OK toast (the seen-id de-dupe skips FAILED → OK
      // because it never passed through PENDING again).
      const maxAttempts = job.opts.attempts ?? 1;
      const isFinalAttempt = job.attemptsMade + 1 >= maxAttempts;
      if (isFinalAttempt) {
        await prisma.trendingFormatExampleVideo.update({
          where: { id: exampleVideoId },
          data: { fetchStatus: "FAILED", fetchError: message },
        });
        console.error(
          `[example-video] ${exampleVideoId} FAILED (attempt ${job.attemptsMade + 1}/${maxAttempts}): ${message}`,
        );
      } else {
        // Surface the latest error in fetchError so admins watching the row
        // get diagnostic context, but keep fetchStatus on PENDING so the UI
        // doesn't toast a false terminal failure. BullMQ will retry.
        await prisma.trendingFormatExampleVideo.update({
          where: { id: exampleVideoId },
          data: {
            fetchStatus: "PENDING",
            fetchError: `Attempt ${job.attemptsMade + 1}/${maxAttempts} failed: ${message}`,
          },
        });
        console.warn(
          `[example-video] ${exampleVideoId} retry-eligible (attempt ${job.attemptsMade + 1}/${maxAttempts}): ${message}`,
        );
      }
      throw err;
    }
  },
  ),
  {
    connection: getRedisConnection(),
    prefix: getQueuePrefix(),
    concurrency: 3,
    stalledInterval: 5 * 60 * 1000,
    maxStalledCount: 2,
  },
);

attachWorkerEventAlerts(exampleVideoWorker, ALERT_SOURCES.EXAMPLE_VIDEO);

exampleVideoWorker.on("completed", (job) => {
  console.log(`[example-video] Job ${job.id} completed`);
});

exampleVideoWorker.on("failed", (job, err) => {
  console.error(`[example-video] Job ${job?.id} failed:`, err.message);
});

console.log("[example-video] Ready — listening for fetch-example-video jobs");

export { exampleVideoWorker };
