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
import { uploadBuffer, getPublicUrl } from "@/lib/storage";
import type { ExampleVideoJobData } from "@/lib/queue";
import { getWorkerConnection as getRedisConnection } from "@/lib/redis-connection";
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
 * Mirrors the install pattern from worker/scrape.ts: idempotent — if yt-dlp
 * is already present (Dockerfile install, dev env, etc.) this is a no-op.
 * Failure is non-fatal — example-video jobs continue to work via RapidAPI;
 * only the fallback path is degraded.
 */
function ensureYtDlpInstalled(): void {
  try {
    execSync("which yt-dlp", { stdio: "ignore" });
    console.log("[example-video] yt-dlp found on PATH");
    return;
  } catch {
    // Not on PATH — try to install.
  }
  console.log("[example-video] Installing yt-dlp...");
  try {
    execSync(
      "curl --fail --location --max-time 30 https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp && chmod +x /usr/local/bin/yt-dlp",
      { stdio: "inherit" },
    );
    console.log("[example-video] yt-dlp installed to /usr/local/bin ✓");
  } catch {
    try {
      execSync(
        "curl --fail --location --max-time 30 https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /tmp/yt-dlp && chmod +x /tmp/yt-dlp",
        { stdio: "inherit" },
      );
      process.env.PATH = `/tmp:${process.env.PATH}`;
      console.log("[example-video] yt-dlp installed to /tmp ✓");
    } catch {
      console.warn(
        "[example-video] Could not install yt-dlp — fallback metadata path disabled, relying on RapidAPI",
      );
    }
  }
}

ensureYtDlpInstalled();


/**
 * Download a thumbnail and mirror it to S3. Returns the durable public URL,
 * or the original URL on failure (best-effort — never blocks the job).
 */
async function mirrorThumbnail(
  exampleVideoId: string,
  thumbnailUrl: string | null,
): Promise<string | null> {
  if (!thumbnailUrl) return null;
  try {
    const res = await fetch(thumbnailUrl, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; RippleUGC/1.0)" },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return thumbnailUrl;
    const contentType = res.headers.get("content-type") ?? "image/jpeg";
    const ext = contentType.includes("png") ? "png" : "jpg";
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length === 0) return thumbnailUrl;
    const path = `inspiration/example-videos/${exampleVideoId}.${ext}`;
    await uploadBuffer(path, buffer, contentType);
    return getPublicUrl(path);
  } catch (err) {
    console.warn(
      `[example-video] Thumbnail mirror failed for ${exampleVideoId}:`,
      err instanceof Error ? err.message : String(err),
    );
    return thumbnailUrl;
  }
}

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
      const durableThumbnail = await mirrorThumbnail(
        exampleVideoId,
        meta.thumbnailUrl,
      );

      await prisma.trendingFormatExampleVideo.update({
        where: { id: exampleVideoId },
        data: {
          platform: meta.platform,
          platformVideoId: meta.platformVideoId,
          caption: meta.caption,
          thumbnailUrl: durableThumbnail,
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
