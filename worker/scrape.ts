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
import { Worker, Job, UnrecoverableError } from "bullmq";
import { prisma } from "@/lib/prisma";
import { refreshPublicCreator } from "@/lib/scrape/refresh-public-creator";
import { Looter2RateLimitError } from "@/lib/scrape/looter2";
import { classifyScrapeError } from "@/lib/scrape/scrape-alert-severity";
import { transcribeFromMedia } from "@/lib/transcription";
import type { ScrapeJobData, TranscribeJobData } from "@/lib/queue";
import { getWorkerConnection as getRedisConnection } from "@/lib/redis-connection";
import {
  withWorkerAlerts,
  attachWorkerEventAlerts,
} from "@/lib/alerts/wrappers";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

// yt-dlp resolves TikTok/Instagram direct media URLs — needed for TikTok
// scraping AND reference-video transcription. Instagram/TikTok change their
// web APIs often, so a stale binary silently STOPS extracting (the resolve
// returns nothing → "Could not download the video").
//
// PINNED per owner decision 2026-07-11: TikTok scraping was fully dead in
// prod (`ERROR: No working app info is available` ×32 — the classic
// stale-yt-dlp-vs-TikTok signature), so the owner asked to bump to the
// current latest stable release AND pin that exact version for reproducible
// builds, instead of floating on `/releases/latest/download`.
//
// TRADE-OFF vs. the previous design (flagged, not silently dropped): this
// file used to self-update to WHATEVER'S NEWEST daily (`yt-dlp -U` / re-curl
// `/releases/latest/download`), specifically because Instagram/TikTok API
// churn makes a stale extractor a recurring failure mode. Pinning means a
// FUTURE TikTok/IG API change will need a new yt-dlp version bump + PR +
// redeploy — it will NOT self-heal within 24h like before. The daily check
// below now only guards against the binary going missing/corrupted
// (ephemeral filesystem, disk pressure); it always reinstalls the SAME
// pinned version, never "whatever's newest".
const YT_DLP_VERSION = "2026.07.04"; // latest stable as of 2026-07-11 — https://github.com/yt-dlp/yt-dlp/releases/tag/2026.07.04
const YT_DLP_URL = `https://github.com/yt-dlp/yt-dlp/releases/download/${YT_DLP_VERSION}/yt-dlp`;

/** Resolve the yt-dlp binary path (PATH first, then the /tmp fallback). */
function ytDlpBinary(): string | null {
  try {
    execSync("which yt-dlp", { stdio: "ignore" });
    return "yt-dlp";
  } catch {
    return existsSync("/tmp/yt-dlp") ? "/tmp/yt-dlp" : null;
  }
}

/** Download the PINNED yt-dlp release — /usr/local/bin, falling back to /tmp. */
function installPinnedYtDlp(): void {
  try {
    execSync(
      `curl -fL --max-time 120 ${YT_DLP_URL} -o /usr/local/bin/yt-dlp && chmod +x /usr/local/bin/yt-dlp`,
      { stdio: "inherit" },
    );
    console.log(
      `[scrape-worker] yt-dlp ${YT_DLP_VERSION} installed to /usr/local/bin ✓`,
    );
  } catch {
    try {
      execSync(
        `curl -fL --max-time 120 ${YT_DLP_URL} -o /tmp/yt-dlp && chmod +x /tmp/yt-dlp`,
        { stdio: "inherit" },
      );
      process.env.PATH = `/tmp:${process.env.PATH}`;
      console.log(
        `[scrape-worker] yt-dlp ${YT_DLP_VERSION} installed to /tmp ✓`,
      );
    } catch {
      console.warn(
        "[scrape-worker] Failed to install yt-dlp — TikTok/Instagram resolution degraded",
      );
    }
  }
}

/** True iff the installed binary is exactly the pinned YT_DLP_VERSION. */
function isPinnedVersionInstalled(bin: string): boolean {
  try {
    const version = execSync(`${bin} --version`, { encoding: "utf8" }).trim();
    return version === YT_DLP_VERSION;
  } catch {
    return false;
  }
}

/**
 * Ensure the PINNED yt-dlp release is installed. Reinstalls the SAME pinned
 * version if the binary is missing or has drifted (e.g. hand-updated) — this
 * never moves to a newer release on its own; bumping YT_DLP_VERSION is a
 * deliberate code change.
 */
function ensurePinnedYtDlp(): void {
  const bin = ytDlpBinary();
  if (!bin || !isPinnedVersionInstalled(bin)) {
    installPinnedYtDlp();
  }
}

ensurePinnedYtDlp();
// Daily self-heal against the binary going missing/corrupted. unref so this
// timer alone never keeps the process alive (BullMQ holds it open). Always
// reinstalls the pinned YT_DLP_VERSION above — see the trade-off note.
setInterval(ensurePinnedYtDlp, 24 * 60 * 60 * 1000).unref();

// ─── Redis connection ────────────────────────────────────────────────────────


// ─── Worker ──────────────────────────────────────────────────────────────────

const processScrapeJob = withWorkerAlerts<ScrapeJobData, void>(
  {
    source: ALERT_SOURCES.SCRAPE_CREATOR,
    code: ALERT_CODES.SCRAPE_FAILED,
    buildContext: (job) => ({ creatorId: job.data.creatorId }),
    // Downgrade EXPECTED scrape failures (provider 429s + terminal
    // private/personal/deleted accounts where every strategy failed) from the
    // ERROR default to WARN so they stop flooding the ERROR tier + the influx
    // detector. Unexpected failures fall through to the ERROR default.
    mapError: (err) => classifyScrapeError(err),
  },
  async (job: Job<ScrapeJobData>) => {
    const { creatorId } = job.data;
    console.log(`[scrape] Processing creator ${creatorId}`);

    // verifier round 1, item 3 — every job on this queue is cron/bulk-
    // triggered (rotation refreshes, tag-refresh, admin backfills routed
    // through scrapeQueue), never a direct interactive call (those call
    // refreshPublicCreator straight from the API route, bypassing the
    // queue) — so this processor passes "bulk" per the PR's own cron=bulk
    // contract, deferring at each provider's daily-budget ceiling instead
    // of burning the interactive-reserved 20% headroom.
    const result = await refreshPublicCreator(creatorId, "bulk");

    if (result.error) {
      console.error(`[scrape] Failed for @${result.username}: ${result.error}`);
      throw new Error(result.error);
    } else {
      console.log(
        `[scrape] ${result.platform} @${result.username}: ${result.videosFound} videos ` +
          `(source: ${result.sourcedFrom ?? "scrape"})`,
      );
    }
  },
);

let scrapeWorker: Worker<ScrapeJobData>;
scrapeWorker = new Worker<ScrapeJobData>(
  "scrape-creator",
  async (job) => {
    try {
      await processScrapeJob(job);
    } catch (err) {
      if (!(err instanceof Looter2RateLimitError)) throw err;

      const maxAttempts = job.opts.attempts ?? 1;
      console.warn(
        `[scrape] Looter2 429 for creator ${job.data.creatorId}; ` +
          `retryAfterMs=${err.retryAfterMs} attempt=${job.attemptsStarted}/${maxAttempts}`,
      );

      if (job.attemptsStarted >= maxAttempts) {
        throw new UnrecoverableError(err.message);
      }

      await scrapeWorker.rateLimit(err.retryAfterMs);
      throw Worker.RateLimitError();
    }
  },
  {
    connection: getRedisConnection(),
    concurrency: 3,
    stalledInterval: 5 * 60 * 1000,
    maxStalledCount: 2,
    // Enables BullMQ's manual rate-limit path. The steady-state cap is above
    // this worker's concurrency, so it only materially pauses work after a
    // provider 429.
    limiter: { max: 3, duration: 1_000 },
  },
);

// The processor above (processScrapeJob) already records ONE domain-specific
// alert (SCRAPE_FAILED / SCRAPE_RATE_LIMITED) for every terminal throw. Skip
// the failed-event WORKER_JOB_FAILED alert so one failed scrape = ONE alert,
// not a second differently-fingerprinted row. Stalled alerts still fire.
attachWorkerEventAlerts(scrapeWorker, ALERT_SOURCES.SCRAPE_CREATOR, {
  skipFailedAlert: true,
});

scrapeWorker.on("failed", (job, err) => {
  console.error(`[scrape] Job ${job?.id} failed:`, err.message);
});

scrapeWorker.on("completed", (job) => {
  console.log(`[scrape] Job ${job.id} completed`);
});

console.log("[scrape-worker] Ready — listening for scrape-creator jobs");

// ─── Transcribe worker ─────────────────────────────────────────────────────
//
// Registered HERE (not worker/index.ts) because this file installs the yt-dlp
// binary on boot — the heavy resolve+download+Whisper path needs it for
// pasted-link refs whose mediaUrl is null (the case that 502'd on Vercel
// serverless, which has no yt-dlp). It rides the SAME side-effect import as
// the scrape worker (worker/index.ts → import "./scrape"), so every "main"
// role replica that runs the scrape worker also runs this one.
const transcribeWorker = new Worker<TranscribeJobData>(
  "transcribe-video",
  withWorkerAlerts<TranscribeJobData, void>(
    {
      source: ALERT_SOURCES.SCRAPE_CREATOR,
      code: ALERT_CODES.WORKER_JOB_FAILED,
      buildContext: (job) => ({ videoId: job.data.videoId }),
    },
    async (job: Job<TranscribeJobData>) => {
      const { videoId } = job.data;
      console.log(`[transcribe] Processing video ${videoId}`);
      await transcribeFromMedia(videoId);
      console.log(`[transcribe] Video ${videoId} transcribed`);
    },
  ),
  {
    connection: getRedisConnection(),
    concurrency: 2,
    stalledInterval: 5 * 60 * 1000,
    maxStalledCount: 2,
  },
);

// The processor wrapper above already records WORKER_JOB_FAILED for every
// terminal throw. Skip the failed-event alert so the same failure isn't
// double-counted on the shared WORKER_JOB_FAILED fingerprint. Stalled alerts
// still fire (a stall happens outside the processor).
attachWorkerEventAlerts(transcribeWorker, ALERT_SOURCES.SCRAPE_CREATOR, {
  skipFailedAlert: true,
});

transcribeWorker.on("failed", (job, err) => {
  console.error(`[transcribe] Job ${job?.id} failed:`, err.message);
});

transcribeWorker.on("completed", (job) => {
  console.log(`[transcribe] Job ${job.id} completed`);
});

console.log("[transcribe-worker] Ready — listening for transcribe-video jobs");

export { transcribeWorker };
