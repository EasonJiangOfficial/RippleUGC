/**
 * Scrape Worker — runs as a separate Railway service.
 * Processes "scrape-creator" jobs to refresh public creator videos.
 *
 * Runs on Railway's dedicated IP to avoid Vercel's shared IP being
 * rate-limited by Instagram/TikTok.
 *
 * Start with: npx tsx worker/scrape.ts
 */
import "dotenv/config";
import { execSync } from "child_process";
import { existsSync } from "fs";
import { Worker, Job } from "bullmq";
import { prisma } from "@/lib/prisma";
import { refreshPublicCreator } from "@/lib/scrape/refresh-public-creator";
import type { ScrapeJobData } from "@/lib/queue";
import { getWorkerConnection as getRedisConnection } from "@/lib/redis-connection";
import {
  withWorkerAlerts,
  attachWorkerEventAlerts,
} from "@/lib/alerts/wrappers";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

// Install yt-dlp binary if not already present (needed for TikTok scraping)
try {
  execSync("which yt-dlp", { stdio: "ignore" });
  console.log("[scrape-worker] yt-dlp found");
} catch {
  console.log("[scrape-worker] Installing yt-dlp...");
  try {
    execSync("curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp && chmod +x /usr/local/bin/yt-dlp", { stdio: "inherit" });
    console.log("[scrape-worker] yt-dlp installed ✓");
  } catch (e) {
    // Try alternate location if /usr/local/bin isn't writable
    try {
      execSync("curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /tmp/yt-dlp && chmod +x /tmp/yt-dlp", { stdio: "inherit" });
      process.env.PATH = `/tmp:${process.env.PATH}`;
      console.log("[scrape-worker] yt-dlp installed to /tmp ✓");
    } catch {
      console.warn("[scrape-worker] Failed to install yt-dlp — TikTok scraping will use RapidAPI fallback");
    }
  }
}

// ─── Redis connection ────────────────────────────────────────────────────────


// ─── Worker ──────────────────────────────────────────────────────────────────

const scrapeWorker = new Worker<ScrapeJobData>(
  "scrape-creator",
  withWorkerAlerts<ScrapeJobData, void>(
    {
      source: ALERT_SOURCES.SCRAPE_CREATOR,
      code: ALERT_CODES.SCRAPE_FAILED,
      buildContext: (job) => ({ creatorId: job.data.creatorId }),
      mapError: (err) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (/rate.?limit|429|too many requests/i.test(msg)) {
          return { code: ALERT_CODES.SCRAPE_RATE_LIMITED, severity: "WARN" };
        }
        return;
      },
    },
    async (job: Job<ScrapeJobData>) => {
      const { creatorId } = job.data;
      console.log(`[scrape] Processing creator ${creatorId}`);

      const result = await refreshPublicCreator(creatorId);

      if (result.error) {
        console.error(`[scrape] Failed for @${result.username}: ${result.error}`);
        throw new Error(result.error);
      } else {
        console.log(`[scrape] ${result.platform} @${result.username}: ${result.videosFound} videos`);
      }
    },
  ),
  { connection: getRedisConnection(), concurrency: 3, stalledInterval: 5 * 60 * 1000, maxStalledCount: 2 }
);

attachWorkerEventAlerts(scrapeWorker, ALERT_SOURCES.SCRAPE_CREATOR);

scrapeWorker.on("failed", (job, err) => {
  console.error(`[scrape] Job ${job?.id} failed:`, err.message);
});

scrapeWorker.on("completed", (job) => {
  console.log(`[scrape] Job ${job.id} completed`);
});

console.log("[scrape-worker] Ready — listening for scrape-creator jobs");
