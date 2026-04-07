/**
 * Warmup Worker — runs as a separate process from the main post worker.
 *
 * Manages a single shared Playwright browser instance and processes warmup
 * jobs in parallel using isolated BrowserContext per account.
 *
 * Start with: npm run warmup-worker
 *
 * Architecture:
 *  - One shared chromium browser (stays warm, ~200MB)
 *  - One BrowserContext per warmup job (~150MB each, isolated cookie jar)
 *  - All contexts run in parallel — true simultaneous multi-account warmup
 *  - Contexts are destroyed after each warmup completes
 */
import "dotenv/config";
import { Worker, Job } from "bullmq";
import { chromium as playwrightChromium, type Browser } from "playwright";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";
import { uploadBuffer, getPublicUrl } from "@/lib/storage";
import { runWarmup } from "@/lib/engagement/warmup-bot";
import type { WarmupJobData } from "@/lib/queue";

// Use playwright-extra with stealth plugin to avoid CAPTCHA detection
let chromium: typeof playwrightChromium;
try {
  const { chromium: stealthChromium } = require("playwright-extra");
  const StealthPlugin = require("puppeteer-extra-plugin-stealth");
  stealthChromium.use(StealthPlugin());
  chromium = stealthChromium;
  console.log("[warmup-worker] Stealth plugin loaded — anti-detection enabled");
} catch {
  chromium = playwrightChromium;
  console.log("[warmup-worker] Stealth plugin not available — using standard Playwright");
}

// ─── Redis connection ────────────────────────────────────────────────────────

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

// ─── Shared browser ──────────────────────────────────────────────────────────

let browser: Browser | null = null;

async function getBrowser(): Promise<Browser> {
  if (browser && browser.isConnected()) return browser;

  console.log("[warmup-worker] Launching shared Chromium browser...");
  browser = await chromium.launch({
    headless: process.env.ENGAGEMENT_HEADLESS !== "false",
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
    ],
  });

  browser.on("disconnected", () => {
    console.warn("[warmup-worker] Browser disconnected — will relaunch on next job");
    browser = null;
  });

  console.log("[warmup-worker] Browser ready");
  return browser;
}

// ─── Worker ──────────────────────────────────────────────────────────────────

const concurrency = parseInt(process.env.WARMUP_CONCURRENCY ?? "20", 10);

const warmupWorker = new Worker<WarmupJobData>(
  "warmup-session",
  async (job: Job<WarmupJobData>) => {
    const { connectedAccountId, platform, username, scheduledPostId, sessionType, recordVideo: shouldRecord } = job.data;
    console.log(
      `[warmup-worker] Starting ${platform} warmup for @${username} (${sessionType}${shouldRecord ? ", recording" : ""})`
    );

    // Fetch cookies
    const account = await prisma.connectedAccount.findUnique({
      where: { id: connectedAccountId },
      select: { browserCookies: true, cookieExpiresAt: true, autoWarmup: true },
    });

    if (!account?.autoWarmup) {
      console.log(`[warmup-worker] @${username} autoWarmup disabled — skipping`);
      return;
    }

    if (!account.browserCookies) {
      console.log(`[warmup-worker] @${username} no cookies linked — skipping`);
      return;
    }

    const isExpired = account.cookieExpiresAt && new Date() > account.cookieExpiresAt;
    if (isExpired) {
      console.warn(`[warmup-worker] @${username} cookies expired — skipping`);
      return;
    }

    let cookies: Array<{ name: string; value: string; domain: string; path: string }>;
    try {
      cookies = JSON.parse(decrypt(account.browserCookies));
    } catch (err) {
      console.error(`[warmup-worker] @${username} cookie decrypt failed:`, err);
      return;
    }

    // Create engagement session record
    const session = await prisma.engagementSession.create({
      data: {
        connectedAccountId,
        scheduledPostId: scheduledPostId ?? null,
        platform,
        sessionType,
        status: "PENDING",
      },
    });

    // Get shared browser and create isolated context
    const sharedBrowser = await getBrowser();
    const viewport = platform === "INSTAGRAM"
      ? { width: 390, height: 844 }
      : { width: 900, height: 800 }; // TikTok desktop needs wider viewport for icons
    const context = await sharedBrowser.newContext({
      userAgent:
        platform === "INSTAGRAM"
          ? "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
          // TikTok: desktop UA — mobile swiper doesn't respond to programmatic scroll
          : "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      viewport,
      // Instagram needs isMobile for proper Reels layout
      ...(platform === "INSTAGRAM" ? { hasTouch: true, isMobile: true } : {}),
      ...(shouldRecord ? { recordVideo: { dir: `/tmp/warmup-recordings`, size: viewport } } : {}),
    });

    // Inject cookies
    await context.addCookies(cookies);

    try {
      await runWarmup({
        sessionId: session.id,
        platform,
        username,
        context,
      });
    } finally {
      // Upload recording to S3 if enabled
      if (shouldRecord) {
        for (const page of context.pages()) {
          const video = page.video();
          if (video) {
            try {
              const videoPath = await video.path();
              if (videoPath) {
                const fs = await import("fs/promises");
                const buffer = Buffer.from(await fs.readFile(videoPath));
                const key = `warmup-recordings/${session.id}.webm`;
                await uploadBuffer(key, buffer, "video/webm");
                const recordingUrl = getPublicUrl(key);
                await prisma.engagementSession.update({
                  where: { id: session.id },
                  data: { recordingUrl },
                });
                console.log(`[warmup-worker] Recording uploaded for @${username}: ${key}`);
                // Clean up temp file
                await fs.unlink(videoPath).catch(() => {});
              }
            } catch (err) {
              console.error(`[warmup-worker] Failed to upload recording for @${username}:`, err);
            }
          }
        }
      }
      await context.close().catch(() => {});
    }
  },
  {
    connection: getRedisConnection(),
    concurrency,
    stalledInterval: 10 * 60 * 1000, // 10 min (warmups are 5 min)
    maxStalledCount: 2,
  }
);

warmupWorker.on("completed", (job) => {
  console.log(`[warmup-worker] Job ${job.id} completed (@${job.data.username})`);
});

warmupWorker.on("failed", (job, err) => {
  console.error(
    `[warmup-worker] Job ${job?.id} failed (@${job?.data.username}):`,
    err.message
  );
});

// ─── Graceful shutdown ───────────────────────────────────────────────────────

async function shutdown() {
  console.log("[warmup-worker] Shutting down...");
  await warmupWorker.close();
  if (browser) await browser.close().catch(() => {});
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

console.log(
  `[warmup-worker] Ready — concurrency: ${concurrency}, listening for warmup-session jobs`
);
