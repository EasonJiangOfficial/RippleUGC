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
import {
  Looter2RateLimitError,
  Looter2PaymentRequiredError,
} from "@/lib/scrape/looter2";
import { classifyScrapeError } from "@/lib/scrape/scrape-alert-severity";
import {
  transcribeFromMedia,
  transcribeJobError,
  sweepStaleTranscriptionTempDirs,
} from "@/lib/transcription";
import { publishTranscriptEvent } from "@/lib/redis-pubsub";
import type { ScrapeJobData, TranscribeJobData } from "@/lib/queue";
import { getWorkerConnection as getRedisConnection, getQueuePrefix } from "@/lib/redis-connection";
import {
  withWorkerAlerts,
  attachWorkerEventAlerts,
} from "@/lib/alerts/wrappers";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { recordAlert, resolveAlertClass } from "@/lib/alerts/record";
import {
  assessYtDlpPinStaleness,
  YT_DLP_PIN_STALE_AFTER_DAYS,
} from "@/lib/scrape/yt-dlp-pin-staleness";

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
// STALENESS GUARD (2026-08-21): bumped to 2026.08.19 (published 2026-08-19,
// the latest stable release) after the pin aged to 48 days and the alert
// below fired in production as designed. MAINTENANCE ONLY — 2026.07.04 was
// NOT the cause of the TikTok transcription outage fixed the same day; that
// binary downloads the reported failing URL fine (see lib/transcription.ts's
// downloadTikTokViaRapidApi for the real cause). Because the pin can silently age past the next
// TikTok/IG web-API change, warnIfYtDlpPinStale() below flags the pin (WARN
// log + deduped ops alert) once it is older than YT_DLP_PIN_STALE_AFTER_DAYS —
// pure offline date math (release tags are dates), no network call on boot.
const YT_DLP_VERSION = "2026.08.19"; // pinned yt-dlp release — latest stable, checked 2026-08-21: https://github.com/yt-dlp/yt-dlp/releases/tag/2026.08.19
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

/**
 * Staleness guard for the pin (the flagged trade-off above, closed): warn +
 * file a deduped ops alert when YT_DLP_VERSION is older than
 * YT_DLP_PIN_STALE_AFTER_DAYS. Pure date math on the release tag — NO network
 * call in the boot path. recordAlert is fire-and-forget (fingerprint-deduped,
 * so the daily re-check increments one row); a DB hiccup must never break the
 * worker boot.
 */
function warnIfYtDlpPinStale(): void {
  const staleness = assessYtDlpPinStaleness(YT_DLP_VERSION, new Date());
  // Close the class in BOTH branches. The alert fingerprints on the pinned
  // version, so bumping the pin orphans the previous version's row: no call
  // site can ever name that fingerprint again, because the code only knows the
  // CURRENT pin. `YT_DLP_PIN_STALE` sat open on pin 2026.07.04 long after the
  // pin moved to 2026.08.19 for exactly that reason. `resolveAlertClass` with
  // `exceptEntityId` retires every superseded pin's row while leaving the
  // current pin's row alone; when the current pin is fresh, nothing is
  // excepted and the whole class closes.
  void resolveAlertClass({
    source: ALERT_SOURCES.SCRAPE_CREATOR,
    code: ALERT_CODES.YT_DLP_PIN_STALE,
    exceptEntityId: staleness.stale ? YT_DLP_VERSION : null,
  });
  if (!staleness.stale) return;
  const ageLabel =
    staleness.ageDays === null ? "unparseable" : `${staleness.ageDays} days old`;
  const message =
    `yt-dlp pin ${YT_DLP_VERSION} is ${ageLabel} (threshold ` +
    `${YT_DLP_PIN_STALE_AFTER_DAYS}d). TikTok/Instagram web-API churn makes a ` +
    `stale extractor a silent failure mode — check ` +
    `https://github.com/yt-dlp/yt-dlp/releases and bump the pin.`;
  console.warn(`[scrape-worker] ${message}`);
  void recordAlert({
    severity: "WARN",
    source: ALERT_SOURCES.SCRAPE_CREATOR,
    code: ALERT_CODES.YT_DLP_PIN_STALE,
    message,
    context: {
      pinnedVersion: YT_DLP_VERSION,
      ageDays: staleness.ageDays,
      thresholdDays: YT_DLP_PIN_STALE_AFTER_DAYS,
    },
    entityType: "YtDlpPin",
    entityId: YT_DLP_VERSION,
  }).catch((err: unknown) => {
    console.warn(
      "[scrape-worker] Failed to record yt-dlp pin-stale alert:",
      err instanceof Error ? err.message : String(err),
    );
  });
}

ensurePinnedYtDlp();
warnIfYtDlpPinStale();
// Daily self-heal against the binary going missing/corrupted. unref so this
// timer alone never keeps the process alive (BullMQ holds it open). Always
// reinstalls the pinned YT_DLP_VERSION above — see the trade-off note. The
// same daily tick re-evaluates pin staleness so a long-running replica still
// flags a pin that ages past the threshold between deploys.
setInterval(() => {
  ensurePinnedYtDlp();
  warnIfYtDlpPinStale();
}, 24 * 60 * 60 * 1000).unref();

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
      // HTTP 402 Payment Required: the RapidAPI plan is exhausted/unpaid.
      // Give up on THIS job immediately — no BullMQ attempt retry and, above
      // all, no `scrapeWorker.rateLimit()` backoff-and-requeue. Retrying a
      // payment failure spends another metered call that cannot succeed; the
      // 422 SCRAPE_RATE_LIMITED occurrences were exactly that waste. Only the
      // account owner can clear it, and the ERROR-tier
      // SCRAPE_PROVIDER_PAYMENT_REQUIRED alert (already recorded by
      // processScrapeJob's classifier) is what tells them.
      if (err instanceof Looter2PaymentRequiredError) {
        console.error(
          `[scrape] Looter2 402 for creator ${job.data.creatorId} — ` +
            `RapidAPI plan exhausted/unpaid; giving up without retry`,
        );
        throw new UnrecoverableError(err.message);
      }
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
    prefix: getQueuePrefix(),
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
      // referenceType rides along so an on-call engineer knows WHICH table to
      // look the id up in — a bare videoId sends them to PublicCreatorVideo,
      // where a failed TrendVideo job's id does not exist.
      buildContext: (job) => ({
        videoId: job.data.videoId,
        referenceType: job.data.referenceType ?? "PUBLIC_CREATOR_VIDEO",
      }),
    },
    async (job: Job<TranscribeJobData>) => {
      const { videoId, referenceType, hintMediaUrl } = job.data;
      // referenceType is optional on TranscribeJobData (absent on jobs
      // enqueued before this field existed) — transcribeFromMedia defaults a
      // missing value to PUBLIC_CREATOR_VIDEO, so an in-flight legacy job
      // keeps working across this deploy. Logged explicitly (rather than left
      // to the default) so a Railway log line always names the source table.
      const typeLabel = referenceType ?? "PUBLIC_CREATOR_VIDEO";
      console.log(`[transcribe] Processing video ${videoId} (${typeLabel})`);
      try {
        await transcribeFromMedia(videoId, referenceType, { hintMediaUrl });
      } catch (err) {
        // Push the FAILURE too, so a waiting client re-POSTs at once and gets
        // the route's real verdict (502, or the 429 a budget denial deserves)
        // instead of polling out its whole window against a dead job. The
        // publish must not change how the job itself fails, so the original
        // error is rethrown for withWorkerAlerts / BullMQ retry — except a
        // no-speech result, which is final (see transcribeJobError).
        publishTranscriptEvent(videoId, typeLabel, { status: "failed" });
        throw transcribeJobError(err);
      }
      console.log(`[transcribe] Video ${videoId} transcribed (${typeLabel})`);
      // Replaces the client's WAIT with a PUSH — see lib/redis-pubsub.ts's
      // publishTranscriptEvent. Fire-and-forget: the poll is still the
      // fallback, so a Redis hiccup costs latency, never a transcript.
      publishTranscriptEvent(videoId, typeLabel, { status: "ready" });
    },
  ),
  {
    connection: getRedisConnection(),
    prefix: getQueuePrefix(),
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

// A job killed mid-run (deploy, OOM, crash) never reaches its `finally`, so
// its temp dir (a spilled download of up to 500 MB) would sit in /tmp until
// the container is replaced. Sweep dirs older than an hour at boot.
// Best-effort and never throws; it logs how many it removed.
void sweepStaleTranscriptionTempDirs();

export { transcribeWorker };
