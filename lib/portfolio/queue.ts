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
