/**
 * workers-crons H4 — worker/refresh-orchestrator-tick.ts keys the same-day scrape
 * dedup on the RETAINED COMPLETED job `daily-<creatorId>-<utcDateKey>`, but
 * scrapeQueue keeps only 200 completed jobs (lib/queue.ts removeOnComplete
 * {count: 200}). Past 200 scrapes in a UTC day the oldest ids are evicted and a
 * catch-up tick re-queues those creators: doubled metered RapidAPI spend with no
 * signal. Real BullMQ on the lane Redis, a throwaway queue with the SAME options.
 * Expected: RED at >200 creators/day (MINOR at today's creator count).
 */
import { afterAll, describe, expect, it } from "vitest";
import { Queue, Worker } from "bullmq";
import { readFileSync } from "node:fs";
import path from "node:path";
import { getRedisConnection, getQueuePrefix } from "@/lib/redis-connection";

const NAME = `qa-h4-scrape-${Date.now().toString(36)}`;
const queue = new Queue(NAME, { connection: getRedisConnection(), prefix: getQueuePrefix(), defaultJobOptions: { attempts: 2, backoff: { type: "fixed", delay: 5000 }, removeOnComplete: { count: 200 }, removeOnFail: { count: 200 } } });
let worker: Worker | null = null;
afterAll(async () => { await worker?.close(); await queue.obliterate({ force: true }).catch(() => {}); await queue.close(); });

describe("H4 same-day dedup vs removeOnComplete 200", () => {
  it("250 completed daily jobs; re-adding the first 50 re-queues them (evicted), the last 50 no-op", async () => {
    const q = readFileSync(path.resolve(process.cwd(), "lib/queue.ts"), "utf8");
    expect(q).toMatch(/new Queue\("scrape-creator"[\s\S]*?removeOnComplete: \{ count: 200 \}/);
    const t = readFileSync(path.resolve(process.cwd(), "worker/refresh-orchestrator-tick.ts"), "utf8");
    expect(t).toMatch(/jobId: `daily-\$\{creator\.id\}-\$\{dateKey\}`/);

    let completed = 0;
    const done = new Promise<void>((resolve) => {
      worker = new Worker(NAME, async () => { /* metered scrape */ }, { connection: getRedisConnection(), prefix: getQueuePrefix(), concurrency: 10 });
      worker.on("completed", () => { completed += 1; if (completed >= 250) resolve(); });
    });
    const day = "2026-09-05";
    for (let i = 0; i < 250; i++) await queue.add(`daily-c${i}`, { creatorId: `c${i}` }, { jobId: `daily-c${i}-${day}` });
    await done;
    await worker!.close(); worker = null;
    expect(await queue.getCompletedCount()).toBe(200);

    // Catch-up tick re-fires the same UTC day for the first 50 and the last 50.
    for (let i = 0; i < 50; i++) await queue.add(`daily-c${i}`, { creatorId: `c${i}` }, { jobId: `daily-c${i}-${day}` });
    for (let i = 200; i < 250; i++) await queue.add(`daily-c${i}`, { creatorId: `c${i}` }, { jobId: `daily-c${i}-${day}` });
    const requeued = await queue.getWaitingCount();
    // Invariant the comment at refresh-orchestrator-tick.ts:551 claims: a same-day re-fire is a no-op.
    expect(requeued).toBe(0);
  }, 120_000);
});
