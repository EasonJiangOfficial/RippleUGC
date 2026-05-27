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
  discoverFormatCandidates,
  isDuplicateOfExistingFormat,
  nameFormatViaLLM,
  publishFormatCandidate,
} from "@/lib/inspiration/format-discovery";
import { getWorkerConnection as getRedisConnection } from "@/lib/redis-connection";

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
    let candidates = 0;

    try {
      const list = await discoverFormatCandidates({
        maxCandidates: CANDIDATE_POOL_SIZE,
      });
      candidates = list.length;

      for (const candidate of list) {
        if (published >= cap) break;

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

        // Layer (c): name fuzzy dedup (post-LLM).
        const postLlm = await isDuplicateOfExistingFormat(
          candidate,
          llmOut.name,
        );
        if (postLlm.duplicate) {
          skippedNameDup++;
          console.log(
            `[format-discover] skip post-LLM name dup: ${postLlm.reason}`,
          );
          continue;
        }

        const result = await publishFormatCandidate(candidate, llmOut);
        if (result) {
          published++;
          console.log(
            `[format-discover] published format=${result.formatId} name="${llmOut.name}" members=${candidate.videoRefs.length}`,
          );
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
      `[format-discover] tick=${tick} candidates=${candidates} published=${published} skipped_dup=${skippedDup} skipped_llm=${skippedLlm} skipped_name_dup=${skippedNameDup}`,
    );

    return {
      candidates,
      published,
      skippedDup,
      skippedLlm,
      skippedNameDup,
    };
  },
  {
    connection: getRedisConnection(),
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

// Register the daily repeatable tick — clear stale schedulers first so a
// changed interval (env var bump) takes effect on the next deploy.
(async () => {
  try {
    const repeatables = await formatDiscoveryQueue.getRepeatableJobs();
    for (const r of repeatables) {
      await formatDiscoveryQueue.removeRepeatableByKey(r.key);
    }
    if (!ENABLED) {
      console.log(
        "[format-discover] disabled — repeatable job not registered",
      );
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
  } catch (err) {
    console.error("[format-discover] Failed to register repeatable job:", err);
  }
})();

console.log(
  "[format-discover] Ready — listening for format-discover jobs",
);

export { formatDiscoveryWorker };
