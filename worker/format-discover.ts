/**
 * Format-discovery worker — research-agent overhaul Phase 3.
 *
 * A daily repeatable job clusters enriched videos (TrendVideo +
 * PublicCreatorVideo) by embedding cosine similarity and auto-publishes new
 * TrendingFormat rows when clusters pass three-layer dedup. See
 * lib/inspiration/format-discovery.ts for the clustering + dedup logic.
 *
 * Shape mirrors worker/popular-creator-enrich.ts: side-effect imported by
 * worker/index.ts so a single Railway process runs this alongside the other
 * Inspiration workers.
 *
 * Daily cap: at most FORMAT_DISCOVERY_DAILY_MAX (default 5) new formats per
 * run. Disable entirely with FORMAT_DISCOVERY_ENABLED=false.
 */
import { Worker, Job } from "bullmq";
import { prisma } from "@/lib/prisma";
import {
  formatDiscoveryQueue,
  type FormatDiscoveryJobData,
} from "@/lib/queue";
import {
  computeClusterHash,
  discoverFormatCandidates,
  isDuplicateOfExistingFormat,
  nameFormatViaLLM,
  publishFormatCandidate,
} from "@/lib/inspiration/format-discovery";
import { getWorkerConnection as getRedisConnection, getQueuePrefix } from "@/lib/redis-connection";
import { withCronLock } from "@/lib/cron-lock";
import { keepRegistered } from "./repeatable-registration";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";

/** How often the repeatable discovery job ticks (default daily). */
const DISCOVERY_INTERVAL_MS =
  Number(process.env.FORMAT_DISCOVERY_INTERVAL_MS) || 24 * 60 * 60 * 1000;
/** Hard cap on auto-published formats per run (default 5). */
const DAILY_MAX_AUTO_PUBLISHED =
  Number(process.env.FORMAT_DISCOVERY_DAILY_MAX) || 5;
/** Absolute ceiling on caller-supplied maxAutoPublished to bound damage. */
const ABSOLUTE_DAILY_MAX_CAP = 25;
/** Discovery is off if FORMAT_DISCOVERY_ENABLED=false. */
const ENABLED = process.env.FORMAT_DISCOVERY_ENABLED !== "false";
/** Candidate pool size — we keep the funnel wide and let dedup trim. */
const CANDIDATE_POOL_SIZE = 20;

const formatDiscoveryWorker = new Worker<FormatDiscoveryJobData>(
  "format-discover",
  async (job: Job<FormatDiscoveryJobData>) => {
    const tick = new Date().toISOString();

    if (!ENABLED) {
      console.log(
        `[format-discover] tick=${tick} disabled (FORMAT_DISCOVERY_ENABLED=false)`,
      );
      return { processed: 0, disabled: true };
    }

    const cap = Math.min(
      Math.max(job.data.maxAutoPublished ?? DAILY_MAX_AUTO_PUBLISHED, 0),
      ABSOLUTE_DAILY_MAX_CAP,
    );

    if (cap === 0) {
      console.log(
        `[format-discover] tick=${tick} cap=0 — nothing to do`,
      );
      return { processed: 0 };
    }

    let published = 0;
    let skippedDup = 0;
    let skippedLlm = 0;
    let skippedNameDup = 0;
    let skippedClusterHash = 0;
    let candidates = 0;

    try {
      const list = await discoverFormatCandidates({
        maxCandidates: CANDIDATE_POOL_SIZE,
      });
      candidates = list.length;

      for (const candidate of list) {
        if (published >= cap) break;

        // ── Layer 0 (NEW post-mortem #5 codex revision): stable cluster-hash.
        // Computed from the SORTED list of member video IDs, so two runs
        // that surface the same members (in any order) hash identically.
        // If the hash already exists, we know this is literally the same
        // cluster — bump the existing format's clusterMemberCount and skip
        // the LLM-naming call (the expensive step) entirely.
        const clusterHash = computeClusterHash(
          candidate.videoRefs.map((r) => r.id),
        );
        const existingByHash = await prisma.trendingFormat.findFirst({
          where: { clusterHash },
          select: { id: true, clusterMemberCount: true, name: true },
        });
        if (existingByHash) {
          skippedClusterHash++;
          await prisma.trendingFormat.update({
            where: { id: existingByHash.id },
            data: {
              clusterMemberCount: candidate.videoRefs.length,
              // A re-surfaced cluster is the ONE unambiguous "this format is
              // STILL trending" event the pipeline produces — the same
              // membership clustered again on today's corpus. Re-stamping
              // here is what keeps a long-lived-but-active format inside the
              // public Week/Month windows; `discoveredAt` deliberately stays
              // frozen at first discovery (immutable provenance).
              lastTrendingAt: new Date(),
            },
          });
          console.log(
            `[format-discover] skip cluster-hash dup: hash=${clusterHash.slice(0, 12)} matches existing format "${existingByHash.name}" (id=${existingByHash.id}); bumped clusterMemberCount + lastTrendingAt`,
          );
          continue;
        }

        // Layers (a) + (b): centroid cosine + member overlap.
        const preLlm = await isDuplicateOfExistingFormat(candidate);
        if (preLlm.duplicate) {
          skippedDup++;
          console.log(
            `[format-discover] skip pre-LLM dup: ${preLlm.reason}`,
          );
          continue;
        }

        // Resolve the current niche name for the LLM prompt.
        const currentNiche = candidate.currentNicheId
          ? await prisma.niche.findUnique({
              where: { id: candidate.currentNicheId },
              select: { name: true },
            })
          : null;
        if (!currentNiche) {
          // Without a niche name the prompt loses anchoring — fall back to
          // a neutral label rather than skipping (the format might still be
          // generic enough to name).
        }
        const nicheName = currentNiche?.name ?? "social media";

        // LLM naming — null on schema failures or missing API key.
        const llmOut = await nameFormatViaLLM(candidate, nicheName);
        if (!llmOut) {
          skippedLlm++;
          console.log(
            "[format-discover] skip: nameFormatViaLLM returned null",
          );
          continue;
        }

        // Layer (c+) post-LLM: name fuzzy + structural description embedding
        // + final LLM structural judge.
        const postLlm = await isDuplicateOfExistingFormat(
          candidate,
          llmOut,
        );
        if (postLlm.duplicate) {
          skippedNameDup++;
          console.log(
            `[format-discover] skip post-LLM dup: ${postLlm.reason}`,
          );
          continue;
        }

        // Codex finding #6 + #10 — publishFormatCandidate now writes the
        // clusterHash + clusterEmbedding INSIDE its transaction and returns
        // a discriminated result. We no longer need a follow-up update for
        // the cluster hash; we DO need to handle the failure case explicitly.
        const result = await publishFormatCandidate(candidate, llmOut);
        if (result.ok) {
          published++;
          console.log(
            `[format-discover] published format=${result.formatId} name="${llmOut.name}" members=${candidate.videoRefs.length}${candidate.viralSingleVideo ? " (single-video viral)" : ""} clusterHash=${clusterHash.slice(0, 12)}`,
          );
        } else if (result.kind === "duplicate") {
          // Codex finding #5 — concurrent publisher already wrote the row.
          // Bump the existing format's clusterMemberCount (best-effort) so
          // the audit trail stays accurate, then move on without alerting.
          skippedClusterHash++;
          if (result.existingFormatId) {
            await prisma.trendingFormat
              .update({
                where: { id: result.existingFormatId },
                data: { clusterMemberCount: candidate.videoRefs.length },
              })
              .catch(() => {
                /* informational only */
              });
          }
        } else {
          // Codex finding #10 — real write failure. Record an alert AND
          // re-throw so BullMQ marks the job as failed (so the retry +
          // alert dashboard surface the issue instead of silent data loss).
          await recordAlert({
            severity: "ERROR",
            source: ALERT_SOURCES.FORMAT_DISCOVER,
            code: ALERT_CODES.FORMAT_DISCOVERY_FAILED,
            message: `publishFormatCandidate failed for cluster hash=${clusterHash.slice(0, 12)} name="${llmOut.name}"`,
            error: result.error,
            context: {
              clusterHash: clusterHash.slice(0, 12),
              name: llmOut.name,
              memberCount: candidate.videoRefs.length,
            },
          });
          throw result.error instanceof Error
            ? result.error
            : new Error(String(result.error));
        }
      }
    } catch (err) {
      console.error(
        "[format-discover] tick failed:",
        err instanceof Error ? err.message : String(err),
      );
      throw err;
    }

    console.log(
      `[format-discover] tick=${tick} candidates=${candidates} published=${published} skipped_cluster_hash=${skippedClusterHash} skipped_dup=${skippedDup} skipped_llm=${skippedLlm} skipped_name_dup=${skippedNameDup}`,
    );

    return {
      candidates,
      published,
      skippedClusterHash,
      skippedDup,
      skippedLlm,
      skippedNameDup,
    };
  },
  {
    connection: getRedisConnection(),
    prefix: getQueuePrefix(),
    concurrency: 1, // serial — only one discovery run at a time
    stalledInterval: 15 * 60 * 1000,
    maxStalledCount: 2,
  },
);

formatDiscoveryWorker.on("completed", (job) => {
  console.log(`[format-discover] Job ${job.id} completed`);
});

formatDiscoveryWorker.on("failed", (job, err) => {
  console.error(`[format-discover] Job ${job?.id} failed:`, err.message);
});

// Register the daily repeatable tick.
// ⛔ SINGLE-FLIGHT, AND REMOVE ONLY WHAT IS STALE.
//
// This was remove-ALL-then-add, unlocked, at module load. Two replicas booting
// 200 ms apart both ran it; if the second died between the remove and the add
// (a rolling deploy, an OOM, a SIGKILL) the queue was left with ZERO
// repeatables, enrichment silently stopped until the next boot, and NOTHING
// alerted — the heartbeats for these lanes are written by the enrich crons
// themselves, so the gap erases its own signal.
//
// The rule worker/index.ts's `drive-watch-register` already states and follows:
// registration is single-flight across replicas (a cron lock), it removes only
// repeatables of THIS job name whose interval no longer matches, and it does
// not re-add when a correct one already exists — so a healthy schedule is never
// flapped and a lock we lose costs nothing.
// ⛳ EXPORTED, NOT `void`ed (2026-09-06) — the same change made to
// worker/trend-ingest.ts, for the same measured reason. This promise settles
// AFTER a test that imports this module has finished, and its console.log then
// fires into a closing worker:
//
//   EnvironmentTeardownError: [vitest-worker]: Closing rpc while
//   "onUserConsoleLog" was pending
//
// — ZERO failed tests and exit 1. The post-merge canary calls that `teardown`
// and does not page, but the push gate decides on the child's real exit code
// (correctly — its whole premise is that proof cannot come from parsed text),
// so a push is REFUSED for a run in which nothing failed. Measured here as
// `Tests 42858 passed | 0 failed` -> `test-gate: RED`.
//
// Production is unchanged: same tick, same lock, same catch. The export only
// gives a test something to await.
//
// ⛳ THE STANDING GAP IS CLOSED (2026-09-06, QA A8): `keepRegistered` re-runs
// this registration every 15 minutes for the life of the process. It used to
// run ONCE at module load with nothing to retry it, and `withCronLock` fails
// CLOSED on a Redis error (it warns and returns `{ ran: false }` WITHOUT
// throwing, so the old `.catch` never fired either) — so a Redis blip during
// boot left this queue with zero repeatables until the next deploy, silently.
// The body below is single-flight, remove-only-stale and a no-op when a
// correct repeatable exists, so re-running it is free.
export const formatDiscoverRepeatableRegistration = keepRegistered("format-discover", () => withCronLock(
  "format-discover-repeatable-register",
  5 * 60 * 1000,
  async () => {
  const repeatables = await formatDiscoveryQueue.getRepeatableJobs();
  const mine = repeatables.filter((r) => r.name === "discover-tick");
  // Disabled: remove EVERY one of ours (the schedule must genuinely stop), and
  // never re-add. This is the one case where removing a "current" entry is the
  // intent rather than the bug.
  const wanted = ENABLED ? DISCOVERY_INTERVAL_MS : null;
  for (const r of mine) {
    if (wanted === null || Number(r.every) !== wanted) {
      await formatDiscoveryQueue.removeRepeatableByKey(r.key);
    }
  }
  if (!ENABLED) {
    console.log("[format-discover] disabled — repeatable job not registered");
    return;
  }
  if (mine.some((r) => Number(r.every) === DISCOVERY_INTERVAL_MS)) {
    console.log("[format-discover] Repeatable discovery already registered — leaving in place");
    return;
  }
  await formatDiscoveryQueue.add(
    "discover-tick",
    {},
    {
      repeat: { every: DISCOVERY_INTERVAL_MS },
      jobId: "format-discover-tick",
    },
  );
  console.log(
    `[format-discover] Repeatable discovery registered (every ${Math.round(
      DISCOVERY_INTERVAL_MS / 3_600_000,
    )} h)`,
  );
}));

console.log(
  "[format-discover] Ready — listening for format-discover jobs",
);

export { formatDiscoveryWorker };
