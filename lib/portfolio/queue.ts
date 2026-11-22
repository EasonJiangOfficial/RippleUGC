/**
 * BullMQ queue for portfolio generation jobs.
 *
 * Kept separate from `lib/queue.ts` so the portfolio worker (a distinct
 * Railway service) only needs to import this module. The worker runs at
 * concurrency 1 with a long lock — generation is a 10+ minute CLI + build
 * pipeline.
 */
import { Queue } from "bullmq";
import { getRedisConnection, getQueuePrefix } from "@/lib/redis-connection";
import { failFastQueue } from "@/lib/redis-fail-fast";

export const PORTFOLIO_QUEUE_NAME = "generate-portfolio";

// failFastQueue: see lib/redis-fail-fast.ts.
export const portfolioQueue = failFastQueue(new Queue(PORTFOLIO_QUEUE_NAME, {
  connection: getRedisConnection(),
  prefix: getQueuePrefix(),
  defaultJobOptions: {
    attempts: 2,
    backoff: { type: "fixed", delay: 60_000 }, // fixed 60s — CLI rate-limit safe
    removeOnComplete: { count: 100 },
    removeOnFail: { count: 200 },
  },
}));

export interface PortfolioJobData {
  portfolioId: string;
  /** PortfolioJob row id — the worker uses this for the stale-job guard. */
  jobId: string;
  type: "INITIAL" | "REGENERATION";
  /**
   * Optional admin override — when `true`, the worker bypasses the
   * skill-output cache lookup at job start and re-runs the full Claude
   * CLI even if a cached `./out/` exists for this
   * `(skillSourceHash, portfolioId, briefHash)`.
   *
   * Why this exists: the cache key is namespaced by a hash of every
   * seeded SKILL.md (see `computeSkillSourceHash` in
   * `lib/portfolio/skill-output-cache.ts`). A skill-source change
   * already auto-invalidates the cache via the prefix shift — operators
   * do NOT need `forceFreshGenerate` for that case anymore. The flag is
   * preserved for SAME-skill-source scenarios where the operator still
   * wants a deterministic re-run (debugging a build, verifying that an
   * unrelated config change still produces the same output, etc.).
   *
   * Default: `false`. Routes that don't explicitly opt in see the normal
   * cache-first path. The submit route never sets this — initial briefs
   * have nothing in cache, so it would be a no-op.
   */
  forceFreshGenerate?: boolean;
}

/**
 * Enqueue a generation job and return the BullMQ job id so the caller can
 * persist it onto the `PortfolioJob` row for the stale-job guard.
 */
export async function enqueuePortfolioJob(
  data: PortfolioJobData,
): Promise<string> {
  const job = await portfolioQueue.add("generate", data, {
    jobId: `portfolio-${data.portfolioId}-v${data.jobId}`,
  });
  return job.id ?? `portfolio-${data.portfolioId}-v${data.jobId}`;
}
