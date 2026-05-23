/**
 * BullMQ queue for portfolio generation jobs.
 *
 * Kept separate from `lib/queue.ts` so the portfolio worker (a distinct
 * Railway service) only needs to import this module. The worker runs at
 * concurrency 1 with a long lock — generation is a 10+ minute CLI + build
 * pipeline.
 */
import { Queue } from "bullmq";
import { getRedisConnection } from "@/lib/redis-connection";

export const PORTFOLIO_QUEUE_NAME = "generate-portfolio";

export const portfolioQueue = new Queue(PORTFOLIO_QUEUE_NAME, {
  connection: getRedisConnection(),
  defaultJobOptions: {
    attempts: 2,
    backoff: { type: "fixed", delay: 60_000 }, // fixed 60s — CLI rate-limit safe
    removeOnComplete: { count: 100 },
    removeOnFail: { count: 200 },
  },
});

export interface PortfolioJobData {
  portfolioId: string;
  /** PortfolioJob row id — the worker uses this for the stale-job guard. */
  jobId: string;
  type: "INITIAL" | "REGENERATION";
  /**
   * Optional admin override — when `true`, the worker bypasses the
   * skill-output cache lookup at job start and re-runs the full Claude CLI
   * even if a cached `./out/` exists for this `(portfolioId, briefHash)`.
   *
   * Why this exists: the cache is keyed by `(portfolioId, briefHash)`, and
   * the brief hash alone doesn't capture changes to the SKILL itself. If
   * the `/ugc-portfolio-maker` skill source is updated (template changes,
   * style fixes, copy tweaks), the cached tarball is now stale but the
   * brief hash still matches. `forceFreshGenerate` is the operator escape
   * hatch for those cases — typically toggled on a one-off admin retry to
   * verify a skill change actually lands.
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
