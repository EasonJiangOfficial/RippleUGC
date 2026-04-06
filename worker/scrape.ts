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
import { Worker, Job } from "bullmq";
import { prisma } from "@/lib/prisma";
import { refreshPublicCreator } from "@/lib/scrape/refresh-public-creator";
import type { ScrapeJobData } from "@/lib/queue";

// ─── Redis connection ────────────────────────────────────────────────────────

function getRedisConnection() {
  const url = process.env.REDIS_URL ?? "redis://localhost:6379";
  const parsed = new URL(url);
  return {
    host: parsed.hostname,
    port: parseInt(parsed.port),
    password: parsed.password || undefined,
    username: parsed.username || undefined,
    tls: parsed.protocol === "rediss:" ? {} : undefined,
    maxRetriesPerRequest: null as null,
  };
}

// ─── Worker ──────────────────────────────────────────────────────────────────

const scrapeWorker = new Worker<ScrapeJobData>(
  "scrape-creator",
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
  { connection: getRedisConnection(), concurrency: 3, stalledInterval: 5 * 60 * 1000, maxStalledCount: 2 }
);

scrapeWorker.on("failed", (job, err) => {
  console.error(`[scrape] Job ${job?.id} failed:`, err.message);
});

scrapeWorker.on("completed", (job) => {
  console.log(`[scrape] Job ${job.id} completed`);
});

console.log("[scrape-worker] Ready — listening for scrape-creator jobs");
