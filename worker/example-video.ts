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
import { Worker, Job } from "bullmq";
import { prisma } from "@/lib/prisma";
import { fetchSingleVideo } from "@/lib/scrape/fetch-single-video";
import { uploadBuffer, getPublicUrl } from "@/lib/storage";
import type { ExampleVideoJobData } from "@/lib/queue";

function getRedisConnection() {
  const url = process.env.REDIS_URL ?? "redis://localhost:6379";
  const parsed = new URL(url);
  return {
    host: parsed.hostname,
    port: Number(parsed.port) || 6379,
    password: parsed.password || undefined,
    tls: parsed.protocol === "rediss:" ? {} : undefined,
  };
}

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
      await prisma.trendingFormatExampleVideo.update({
        where: { id: exampleVideoId },
        data: { fetchStatus: "FAILED", fetchError: message },
      });
      console.error(`[example-video] ${exampleVideoId} FAILED: ${message}`);
      throw err;
    }
  },
  {
    connection: getRedisConnection(),
    concurrency: 3,
    stalledInterval: 5 * 60 * 1000,
    maxStalledCount: 2,
  },
);

exampleVideoWorker.on("completed", (job) => {
  console.log(`[example-video] Job ${job.id} completed`);
});

exampleVideoWorker.on("failed", (job, err) => {
  console.error(`[example-video] Job ${job?.id} failed:`, err.message);
});

console.log("[example-video] Ready — listening for fetch-example-video jobs");

export { exampleVideoWorker };
