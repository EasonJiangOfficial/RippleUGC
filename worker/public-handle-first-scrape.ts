/**
 * The first scrape of a tracking-only (PUBLIC_HANDLE) account, right after a
 * coach adds it by username or it is put on a deal (owner 2026-11-05: "If users
 * attach new accounts ... and it's not already scraped, then you need to scrape
 * it"). The producer is lib/sync/first-sync-on-attach.ts via lib/queue.ts
 * enqueuePublicHandleFirstScrape; the queue's doc has the job-id and retry rules.
 *
 * Enrich role: the role that runs the `public-handle-feed-refresh` tick. The
 * job runs that tick's own per-account step (refreshOnePublicHandleAccount):
 * same eligibility, login-held skip, hourly gate key, scraper metering key and
 * budget tiers. Concurrency 1: an add burst drains one account at a time, as
 * the tick reads them.
 */
import { Worker, type Job } from "bullmq";
import { getQueuePrefix, getWorkerConnection } from "@/lib/redis-connection";
import {
  PUBLIC_HANDLE_FIRST_SCRAPE_QUEUE,
  type PublicHandleFirstScrapeJobData,
} from "@/lib/queue";
import { refreshOnePublicHandleAccount } from "@/lib/sync/public-handle-refresh";

export async function processPublicHandleFirstScrape(job: Pick<Job<PublicHandleFirstScrapeJobData>, "data">) {
  return refreshOnePublicHandleAccount(job.data.accountId, { mode: "first-scrape", source: "first-scrape" });
}

export const publicHandleFirstScrapeWorker = new Worker<PublicHandleFirstScrapeJobData>(
  PUBLIC_HANDLE_FIRST_SCRAPE_QUEUE,
  processPublicHandleFirstScrape,
  { connection: getWorkerConnection(), prefix: getQueuePrefix(), concurrency: 1 },
);

publicHandleFirstScrapeWorker.on("failed", (job, err) => {
  // One attempt only: the 30-minute tick picks the account up.
  console.error(`[public-handle-feed] first-scrape job failed account=${job?.data.accountId ?? "?"}:`, err.message);
});

console.log("[public-handle-feed] Ready — listening for public-handle-first-scrape jobs");
