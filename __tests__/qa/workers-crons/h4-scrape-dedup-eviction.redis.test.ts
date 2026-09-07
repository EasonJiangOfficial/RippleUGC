/**
 * workers-crons H4 — same-day scrape dedup vs `removeOnComplete: { count: 200 }`.
 *
 * ═══ THE FINDING ═══════════════════════════════════════════════════════════
 * `scrapeQueue` (lib/queue.ts) retains only 200 completed jobs. A dedup keyed
 * on the RETAINED COMPLETED job `daily-<creatorId>-<utcDateKey>` therefore
 * stops deduping past 200 scrapes in a UTC day: the oldest ids are evicted,
 * `add()` stops being a no-op, and a catch-up tick re-queues creators it
 * already scraped today — doubled metered RapidAPI spend with no signal.
 * Harmless below ~200 creators/day and silently wrong above it, which is the
 * worst shape a cost guard can have.
 *
 * ═══ WHAT WAS RE-MEASURED (2026-09-06) ═════════════════════════════════════
 * The BullMQ half of the defect is REAL and is reproduced below — 250
 * completions, the first 50 ids evicted, re-adding them produces 50 waiting
 * jobs. What changed is that the jobId is no longer the guard.
 * `worker/refresh-orchestrator-tick.ts` now skips any creator whose
 * `lastScrapedAt` is already today (every terminal scrape path stamps it), so
 * the dedup key lives on the ROW, in Postgres, where no retention window can
 * evict it. The jobId is the BACKSTOP for the one case the row cannot answer:
 * a job queued but not yet run, which has stamped nothing.
 *
 * So the assertion moved with the guard. The old test asserted `waiting === 0`
 * after re-adding evicted ids — a property of BullMQ retention that was never
 * true and that no source change can make true while the count is 200. It now
 * pins BOTH halves of the real design: the eviction happens (so the jobId
 * alone must never be trusted), AND the source carries the durable row-level
 * skip that makes the eviction harmless.
 *
 * Real BullMQ on the lane Redis, a throwaway queue with the SAME options.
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
  it("the durable guard is the ROW, not the retained job id", () => {
    const q = readFileSync(path.resolve(process.cwd(), "lib/queue.ts"), "utf8");
    expect(q).toMatch(/new Queue\("scrape-creator"[\s\S]*?removeOnComplete: \{ count: 200 \}/);
    const t = readFileSync(path.resolve(process.cwd(), "worker/refresh-orchestrator-tick.ts"), "utf8");
    // The backstop is still the date-keyed jobId …
    expect(t).toMatch(/jobId: `daily-\$\{creator\.id\}-\$\{dateKey\}`/);
    // … but the guard that survives eviction is the row's lastScrapedAt, read
    // in the same loop and checked BEFORE the enqueue.
    expect(t).toMatch(/creator\.lastScrapedAt && isSameUtcDay\(creator\.lastScrapedAt, now\)/);
    expect(t).toMatch(/skippedSameDay \+= 1;\s*\n\s*continue;/);
  });

  it("250 completed daily jobs; the first 50 ids ARE evicted, so the jobId alone cannot carry the dedup", async () => {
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

    // A catch-up tick re-fires the same UTC day for the first 50 (evicted) and
    // the last 50 (still retained).
    for (let i = 0; i < 50; i++) await queue.add(`daily-c${i}`, { creatorId: `c${i}` }, { jobId: `daily-c${i}-${day}` });
    const afterEvicted = await queue.getWaitingCount();
    for (let i = 200; i < 250; i++) await queue.add(`daily-c${i}`, { creatorId: `c${i}` }, { jobId: `daily-c${i}-${day}` });
    const afterRetained = await queue.getWaitingCount();
    // Measured, not assumed: retention is a window, not a record. 50 evicted
    // ids re-queue; 50 retained ids no-op. That asymmetry is precisely why the
    // guard cannot live here.
    expect({ evictedRequeued: afterEvicted, retainedRequeued: afterRetained - afterEvicted }).toEqual({ evictedRequeued: 50, retainedRequeued: 0 });
  }, 120_000);
});
