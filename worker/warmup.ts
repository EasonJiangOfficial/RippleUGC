/**
 * Warmup Worker — runs as a separate process from the main post worker.
 *
 * Manages a single shared browser instance (Patchright-patched Chromium) and
 * processes warmup jobs in parallel using isolated BrowserContext per account.
 *
 * Start with: npm run warmup-worker
 *
 * Anti-detection architecture (2026 hardening):
 *  - Patchright drop-in replaces Playwright — removes CDP Runtime.enable leak,
 *    the #1 bot signal. Falls back to stock Playwright if patchright isn't
 *    installed (e.g. in CI).
 *  - Per-account mobile/residential proxy via ConnectedAccount.proxyUrl
 *    (one IP per account — prevents cross-account IP cluster linkage).
 *  - Per-account deterministic fingerprint (ConnectedAccount.fingerprintSeed)
 *    seeds unique UA, viewport, timezone, locale, WebGL renderer, canvas
 *    noise — so accounts don't share a fingerprint cluster.
 *  - WARMUP_USE_REAL_CHROME=true opts into channel: "chrome" (requires real
 *    Chrome install on the host — strongest Patchright mode). Defaults to
 *    stock Chromium, still patched but weaker against advanced detection.
 *
 * Architecture:
 *  - One shared browser (stays warm, ~200MB)
 *  - One BrowserContext per warmup job (~150MB each, isolated cookie jar)
 *  - All contexts run in parallel — true simultaneous multi-account warmup
 *  - Contexts are destroyed after each warmup completes
 */
import "dotenv/config";
import { Worker, Job } from "bullmq";
import type { Browser, BrowserContextOptions } from "playwright";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";
import { uploadBuffer, getPublicUrl } from "@/lib/storage";
import { runWarmup } from "@/lib/engagement/warmup-bot";
import { getFingerprint, buildFingerprintInitScript } from "@/lib/engagement/fingerprint";
import type { WarmupJobData } from "@/lib/queue";
import { getWorkerConnection as getRedisConnection } from "@/lib/redis-connection";
import {
  withWorkerAlerts,
  attachWorkerEventAlerts,
} from "@/lib/alerts/wrappers";
import { ALERT_SOURCES } from "@/lib/alerts/registry";
import { canCreateWarmupSession } from "@/lib/plan";
import { isBrandSponsoredCampaign } from "@/lib/posts/warmup-gate";

// ─── Browser driver selection ────────────────────────────────────────────────
//
// Prefer Patchright (patched Playwright that removes CDP leaks). Fall back to
// stock Playwright if Patchright fails to load. We intentionally do NOT use
// playwright-extra + stealth anymore — that plugin's patches are themselves a
// recognized fingerprint in anti-bot training data (see research doc).

type ChromiumLauncher = typeof import("playwright").chromium;

let chromium: ChromiumLauncher;
let driverName = "playwright";
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const patchright = require("patchright");
  chromium = patchright.chromium as ChromiumLauncher;
  driverName = "patchright";
  console.log("[warmup-worker] Patchright loaded — CDP leak patched");
} catch (err) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const pw = require("playwright");
  chromium = pw.chromium as ChromiumLauncher;
  console.warn(
    "[warmup-worker] Patchright unavailable, falling back to stock Playwright:",
    err instanceof Error ? err.message : err
  );
}

// Use real Chrome binary if explicitly enabled (Patchright's strongest mode).
// Requires Google Chrome installed on the host (e.g. via Railway Dockerfile).
const USE_REAL_CHROME = process.env.WARMUP_USE_REAL_CHROME === "true";

// ─── Redis connection ────────────────────────────────────────────────────────


// ─── Shared browser ──────────────────────────────────────────────────────────

let browser: Browser | null = null;

async function getBrowser(): Promise<Browser> {
  if (browser && browser.isConnected()) return browser;

  console.log(
    `[warmup-worker] Launching shared browser (driver=${driverName}, channel=${USE_REAL_CHROME ? "chrome" : "chromium"})...`
  );
  browser = await chromium.launch({
    headless: process.env.ENGAGEMENT_HEADLESS !== "false",
    // channel: "chrome" uses real Google Chrome installed on the host.
    // Patchright is significantly stronger with real Chrome — it can patch
    // anti-detection values into the Chrome runtime that stock Chromium
    // doesn't support. Requires Chrome installed on the container/host.
    ...(USE_REAL_CHROME ? { channel: "chrome" } : {}),
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      // NOTE: --disable-gpu removed — some anti-bot systems flag missing
      // WebGL output as a virtual-machine signal. Keep GPU enabled even
      // in headless mode (SwiftShader will render).
    ],
  });

  browser.on("disconnected", () => {
    console.warn("[warmup-worker] Browser disconnected — will relaunch on next job");
    browser = null;
  });

  console.log("[warmup-worker] Browser ready");
  return browser;
}

// ─── Proxy helpers ───────────────────────────────────────────────────────────

/**
 * Parse an encrypted proxy URL field into Playwright-compatible proxy config.
 * Returns null if the field is empty / invalid.
 *
 * Expected format after decrypt: "http://user:pass@host:port" OR
 * "http://host:port" (unauthenticated).
 */
function parseProxyUrl(
  encrypted: string | null | undefined
): BrowserContextOptions["proxy"] | null {
  if (!encrypted) return null;
  let decrypted: string;
  try {
    decrypted = decrypt(encrypted);
  } catch {
    console.warn("[warmup-worker] proxy decrypt failed — skipping proxy");
    return null;
  }
  try {
    const parsed = new URL(decrypted);
    const server = `${parsed.protocol}//${parsed.hostname}${parsed.port ? `:${parsed.port}` : ""}`;
    return {
      server,
      ...(parsed.username ? { username: decodeURIComponent(parsed.username) } : {}),
      ...(parsed.password ? { password: decodeURIComponent(parsed.password) } : {}),
    };
  } catch {
    console.warn("[warmup-worker] proxy URL malformed — skipping proxy");
    return null;
  }
}

// ─── Worker ──────────────────────────────────────────────────────────────────

const concurrency = parseInt(process.env.WARMUP_CONCURRENCY ?? "20", 10);

const warmupWorker = new Worker<WarmupJobData>(
  "warmup-session",
  withWorkerAlerts<WarmupJobData, void>(
    {
      source: ALERT_SOURCES.WARMUP,
      buildContext: (job) => ({
        connectedAccountId: job.data.connectedAccountId,
        platform: job.data.platform,
        username: job.data.username,
        sessionType: job.data.sessionType,
      }),
    },
    async (job: Job<WarmupJobData>) => {
    const { connectedAccountId, platform, username, scheduledPostId, sessionType, recordVideo: shouldRecord } = job.data;
    console.log(
      `[warmup-worker] Starting ${platform} warmup for @${username} (${sessionType}${shouldRecord ? ", recording" : ""})`
    );

    // Fetch cookies + anti-detection config
    const account = await prisma.connectedAccount.findUnique({
      where: { id: connectedAccountId },
      select: {
        userId: true,
        browserCookies: true,
        cookieExpiresAt: true,
        autoWarmup: true,
        proxyUrl: true,
        fingerprintSeed: true,
        // Brand-only gate: the account's campaign + brand orgType determine
        // whether warmup is allowed at all (see isBrandSponsoredCampaign).
        campaign: {
          select: {
            brandId: true,
            brand: { select: { orgType: true } },
          },
        },
      },
    });

    if (!account?.autoWarmup) {
      console.log(`[warmup-worker] @${username} autoWarmup disabled — skipping`);
      return;
    }

    // Brand-only (defense-in-depth): even if a job was enqueued, never warm up
    // an account that isn't on a brand-sponsored campaign. An own-campaign or
    // community account with a stale autoWarmup=true is skipped here.
    if (!isBrandSponsoredCampaign(account.campaign)) {
      console.log(
        `[warmup-worker] @${username} not on a brand-sponsored campaign — skipping`,
      );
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

    const sessionCheck = await canCreateWarmupSession(account.userId);
    if (!sessionCheck.allowed) {
      console.warn(`[warmup-worker] @${username} ${sessionCheck.reason}`);
      return;
    }

    let cookies: Array<{ name: string; value: string; domain: string; path: string }>;
    try {
      cookies = JSON.parse(decrypt(account.browserCookies));
    } catch (err) {
      console.error(`[warmup-worker] @${username} cookie decrypt failed:`, err);
      return;
    }

    // Generate deterministic fingerprint for this account
    const fp = getFingerprint(account.fingerprintSeed, platform);

    // Parse per-account proxy if configured
    const proxy = parseProxyUrl(account.proxyUrl);
    if (!proxy) {
      console.warn(
        `[warmup-worker] @${username} no proxy configured — running through worker IP (cluster risk). ` +
        `Configure ConnectedAccount.proxyUrl with a residential/mobile proxy.`
      );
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
    const contextOptions: BrowserContextOptions = {
      userAgent: fp.userAgent,
      viewport: fp.viewport,
      locale: fp.locale,
      timezoneId: fp.timezone,
      // Instagram needs isMobile + hasTouch for proper Reels layout
      ...(platform === "INSTAGRAM" ? { hasTouch: true, isMobile: true } : {}),
      ...(proxy ? { proxy } : {}),
      ...(shouldRecord ? { recordVideo: { dir: `/tmp/warmup-recordings`, size: fp.viewport } } : {}),
    };

    const context = await sharedBrowser.newContext(contextOptions);

    // Inject fingerprint spoofing script BEFORE any page JS runs
    await context.addInitScript(buildFingerprintInitScript(fp));

    // Inject cookies
    await context.addCookies(cookies);

    console.log(
      `[warmup-worker] @${username} context ready — proxy=${proxy ? "yes" : "no"}, ` +
      `fingerprint=${account.fingerprintSeed ? "seeded" : "random"}, tz=${fp.timezone}, ` +
      `viewport=${fp.viewport.width}x${fp.viewport.height}`
    );

    try {
      await runWarmup({
        sessionId: session.id,
        platform,
        username,
        context,
        fingerprintSeed: account.fingerprintSeed,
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
  ),
  {
    connection: getRedisConnection(),
    concurrency,
    stalledInterval: 10 * 60 * 1000, // 10 min (warmups are 5 min)
    maxStalledCount: 2,
  }
);

attachWorkerEventAlerts(warmupWorker, ALERT_SOURCES.WARMUP);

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
  `[warmup-worker] Ready — driver=${driverName}, concurrency=${concurrency}, ` +
  `realChrome=${USE_REAL_CHROME}, listening for warmup-session jobs`
);
