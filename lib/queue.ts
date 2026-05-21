import { Queue } from "bullmq";

// Use parsed URL options to avoid ioredis version conflicts with BullMQ's bundled copy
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

export const postQueue = new Queue("publish-post", {
  connection: getRedisConnection(),
  defaultJobOptions: {
    attempts: 3,
    backoff: {
      type: "exponential",
      delay: 10_000, // 10s → 20s → 40s
    },
    removeOnComplete: { count: 200 },
    removeOnFail: { count: 500 },
  },
});

export interface PublishJobData {
  scheduledPostId: string;
}

// ─── Engagement queue ─────────────────────────────────────────────────────────

export const engagementQueue = new Queue("engagement-session", {
  connection: getRedisConnection(),
  defaultJobOptions: {
    attempts: 1, // engagement sessions should not auto-retry
    removeOnComplete: { count: 200 },
    removeOnFail: { count: 500 },
  },
});

export interface EngagementJobData {
  sessionId: string;
  connectedAccountId: string;
  platform: "INSTAGRAM" | "TIKTOK";
  username: string;
}

// ─── Video matching queue ───────────────────────────────────────────────────

export const matchQueue = new Queue("match-videos", {
  connection: getRedisConnection(),
  defaultJobOptions: {
    attempts: 2,
    backoff: { type: "exponential", delay: 30_000 },
    removeOnComplete: { count: 50 },
    removeOnFail: { count: 100 },
  },
});

export interface MatchJobData {
  userId: string;
  force?: boolean; // re-hash even if hash exists
}

// ─── Warmup queue ────────────────────────────────────────────────────────────

export const warmupQueue = new Queue("warmup-session", {
  connection: getRedisConnection(),
  defaultJobOptions: {
    attempts: 1,
    removeOnComplete: { count: 500 },
    removeOnFail: { count: 500 },
  },
});

export interface WarmupJobData {
  connectedAccountId: string;
  platform: "INSTAGRAM" | "TIKTOK";
  username: string;
  scheduledPostId?: string;
  sessionType: "pre-post" | "post-post";
  recordVideo?: boolean;
}

// ─── Scrape queue (runs on Railway worker to avoid Vercel IP blocks) ────────

export const scrapeQueue = new Queue("scrape-creator", {
  connection: getRedisConnection(),
  defaultJobOptions: {
    attempts: 2,
    backoff: { type: "fixed", delay: 5000 },
    removeOnComplete: { count: 200 },
    removeOnFail: { count: 200 },
  },
});

export interface ScrapeJobData {
  creatorId: string;
}

// ─── Example-video queue (lightweight single-video metadata fetch) ──────────
// Runs on the Railway worker — fetches one trending-format example video's
// metadata + thumbnail from a pasted post URL. Separate from scrapeQueue:
// no full-profile scrape, just oEmbed → yt-dlp for a single video.

export const exampleVideoQueue = new Queue("fetch-example-video", {
  connection: getRedisConnection(),
  defaultJobOptions: {
    attempts: 2,
    backoff: { type: "fixed", delay: 5000 },
    removeOnComplete: { count: 200 },
    removeOnFail: { count: 200 },
  },
});

export interface ExampleVideoJobData {
  exampleVideoId: string;
}

// ─── Drive watch queue ──────────────────────────────────────────────────────

export const driveWatchQueue = new Queue("drive-watch", {
  connection: getRedisConnection(),
  defaultJobOptions: {
    attempts: 1, // polling job — no retries needed
    removeOnComplete: { count: 50 },
    removeOnFail: { count: 100 },
  },
});
