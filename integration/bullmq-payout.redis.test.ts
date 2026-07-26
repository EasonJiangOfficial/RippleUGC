import { describe, it, expect, afterEach } from "vitest";
import { Queue, Worker, type Job, type JobsOptions } from "bullmq";
import { testPrefix, testQueueConnection, testWorkerConnection } from "./redis";

/**
 * Real-BullMQ behavioural tests for the payout queues (#75).
 *
 * WHY: `PAYMENT_MODE` is about to go live and every payout dispatch rides
 * BullMQ, which jumped 5.34 -> 5.81 with **zero** tests against a real instance
 * — all 15 suites that touch it `vi.mock("bullmq")`, which asserts only that we
 * called `.add()`, never that BullMQ then ran the job once. These tests use a
 * real `redis-server` and a real `Worker`, so they observe the library's actual
 * semantics.
 *
 * The queue options used here mirror the two production payout queues verbatim
 * (`lib/queue.ts:276` stripe-connect-payouts, `lib/queue.ts:295`
 * wise-batch-payouts) EXCEPT that `backoff.delay` is scaled from 60_000ms down
 * to a few hundred ms so retry timing is observable in a test. The production
 * values themselves are pinned separately, against the real exported Queue
 * objects, in `bullmq-payout-config.redis.test.ts`.
 */

// ─── Harness ────────────────────────────────────────────────────────────────

interface Rig {
  queue: Queue;
  prefix: string;
  makeWorker: (
    processor: (job: Job) => Promise<unknown>,
    opts?: Record<string, unknown>,
  ) => Worker;
}

const cleanups: Array<() => Promise<void>> = [];

/**
 * A queue + worker factory sharing one unique key prefix, with teardown
 * registered. Cleanup is `obliterate()` scoped to that prefix — this suite never
 * issues FLUSHDB, so it cannot touch a key it did not create.
 */
function rig(label: string, defaultJobOptions: JobsOptions = {}): Rig {
  const prefix = testPrefix(label);
  const queue = new Queue(label, {
    connection: testQueueConnection(),
    prefix,
    defaultJobOptions,
  });

  const workers: Worker[] = [];
  cleanups.push(async () => {
    await Promise.all(workers.map((w) => w.close(true).catch(() => {})));
    await queue.obliterate({ force: true }).catch(() => {});
    await queue.close().catch(() => {});
  });

  return {
    queue,
    prefix,
    makeWorker: (processor, opts = {}) => {
      const w = new Worker(label, processor, {
        connection: testWorkerConnection(),
        prefix,
        ...opts,
      });
      workers.push(w);
      return w;
    },
  };
}

afterEach(async () => {
  const pending = cleanups.splice(0, cleanups.length);
  for (const c of pending) await c();
});

/** Resolve when `predicate` holds, polling every 25ms, else throw after `ms`. */
async function until(
  predicate: () => boolean | Promise<boolean>,
  ms: number,
  what: string,
): Promise<void> {
  const deadline = Date.now() + ms;
  for (;;) {
    if (await predicate()) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ─── 1. Exactly-once on success ─────────────────────────────────────────────

describe("real BullMQ — a successful payout job runs EXACTLY once", () => {
  it("invokes the processor once and leaves the job in the completed set", async () => {
    const r = rig("payout-exactly-once", { attempts: 5 });
    const runs: string[] = [];

    r.makeWorker(async (job) => {
      runs.push(String(job.id));
      return "sent";
    });

    await r.queue.add("fund", { kind: "fund", payCycleId: "pc_1" });

    await until(() => runs.length === 1, 15_000, "the job to be processed");

    // Settle: if BullMQ were going to redeliver, this is when it would happen.
    await sleep(1_500);
    expect(runs).toHaveLength(1);

    const completed = await r.queue.getCompleted();
    expect(completed).toHaveLength(1);
    expect(await r.queue.getFailedCount()).toBe(0);
  });
});

// ─── 2. Retry / backoff ─────────────────────────────────────────────────────

describe("real BullMQ — retry + exponential backoff match the configured options", () => {
  it("retries exactly `attempts` times, spaces them exponentially, then fails", async () => {
    // Production shape (lib/queue.ts:278-286) with delay scaled 60_000 -> 150ms.
    const r = rig("payout-retry", {
      attempts: 3,
      backoff: { type: "exponential", delay: 150 },
      removeOnComplete: { count: 500 },
      removeOnFail: { count: 1_000 },
    });

    const at: number[] = [];
    r.makeWorker(async () => {
      at.push(Date.now());
      throw new Error("wise: insufficient funds");
    });

    await r.queue.add("batch", { kind: "batch", payCycleId: "pc_retry" });

    await until(() => at.length === 3, 20_000, "all 3 attempts");
    await sleep(1_000);

    // `attempts: 3` means 3 TOTAL executions, not 3 retries after the first.
    expect(at).toHaveLength(3);

    // Exponential: delay * 2^(attemptsMade-1) => ~150ms then ~300ms.
    const gap1 = at[1] - at[0];
    const gap2 = at[2] - at[1];
    expect(gap1).toBeGreaterThanOrEqual(120);
    expect(gap2).toBeGreaterThan(gap1);

    // ...and it lands in the failed set, not silently dropped.
    const failed = await r.queue.getFailed();
    expect(failed).toHaveLength(1);
    expect(failed[0].attemptsMade).toBe(3);
    expect(failed[0].failedReason).toContain("insufficient funds");
    expect(await r.queue.getCompletedCount()).toBe(0);
  });
});

// ─── 3. jobId idempotency — the double-pay guard ────────────────────────────

describe("real BullMQ — jobId dedup is what stops a double payout", () => {
  it("collapses a duplicate enqueue of the same jobId into ONE execution", async () => {
    const r = rig("payout-dedup", { attempts: 1 });
    const runs: string[] = [];

    // Add both BEFORE starting a worker, so the dedup is decided by BullMQ's
    // jobId uniqueness rather than by a race with the processor.
    const jobId = "wise-batch-pc_dedup"; // lib/payout/wise-batch-queue.ts:35 shape
    const a = await r.queue.add("batch", { payCycleId: "pc_dedup" }, { jobId });
    const b = await r.queue.add("batch", { payCycleId: "pc_dedup" }, { jobId });

    // Same job — the second add returned the EXISTING job, it did not enqueue.
    expect(a.id).toBe(jobId);
    expect(b.id).toBe(jobId);
    expect(await r.queue.getWaitingCount()).toBe(1);

    r.makeWorker(async (job) => {
      runs.push(String(job.id));
    });

    await until(() => runs.length >= 1, 15_000, "the job to run");
    await sleep(1_500);

    expect(runs).toEqual([jobId]);
  });

  /**
   * THE DOUBLE-PAY VECTOR.
   *
   * `jobId` only dedups while the job RECORD still exists in Redis. Both payout
   * queues set `removeOnComplete: { count: 500 }` (lib/queue.ts:284, :303), so a
   * completed payout job's record is evicted once 500 newer jobs complete on the
   * SAME queue. After eviction, re-adding the identical jobId is no longer a
   * no-op — BullMQ enqueues a brand-new job and the payout runs a SECOND time.
   *
   * This test pins that behaviour with `removeOnComplete: true` (evict
   * immediately), which is the same mechanism with the count set to 0.
   */
  it("STOPS deduping once the completed job record is evicted — re-adding the same jobId RUNS AGAIN", async () => {
    const r = rig("payout-dedup-eviction", {
      attempts: 1,
      removeOnComplete: true, // == { count: 0 }: evict as soon as it completes
    });
    const runs: string[] = [];
    r.makeWorker(async (job) => {
      runs.push(String(job.id));
    });

    const jobId = "stripe-connect-fund-pc_evict"; // lib/stripe/connect-payouts-worker.ts:1083 shape

    await r.queue.add("fund", { payCycleId: "pc_evict" }, { jobId });
    await until(() => runs.length === 1, 15_000, "first execution");

    // The record is gone, so nothing remembers this payout ever happened.
    await until(
      async () => (await r.queue.getJob(jobId)) === undefined,
      10_000,
      "the completed job record to be evicted",
    );

    // Same logical payment, same jobId — and it runs a SECOND time.
    await r.queue.add("fund", { payCycleId: "pc_evict" }, { jobId });
    await until(() => runs.length === 2, 15_000, "second execution");

    expect(runs).toEqual([jobId, jobId]);
  });
});

// ─── 4. Stalled-job recovery — the reprocessing nightmare ───────────────────

describe("real BullMQ — a killed worker's in-flight job is REDELIVERED", () => {
  /**
   * Simulates a Railway worker being SIGKILLed / redeployed mid-payout:
   * `worker.close(true)` force-closes without finishing or releasing the job,
   * exactly like a process death. A second worker's stalled-checker then finds
   * the expired lock and moves the job back to wait.
   *
   * Consequence for money: the processor body runs a SECOND time for ONE
   * enqueue. BullMQ gives no at-most-once guarantee here — safety has to come
   * from the processor being idempotent at the database level.
   */
  it("re-runs the processor after the lock expires (at-least-once, NOT at-most-once)", async () => {
    const r = rig("payout-stalled", { attempts: 1 });

    const started: number[] = [];
    let finished = 0;

    // Worker A: picks the job up, then "crashes" while holding it.
    const a = r.makeWorker(
      async () => {
        started.push(Date.now());
        await sleep(60_000); // never completes on its own
      },
      { lockDuration: 1_000, stalledInterval: 1_000, maxStalledCount: 2 },
    );

    await r.queue.add("batch", { payCycleId: "pc_stall" });
    await until(() => started.length === 1, 15_000, "worker A to pick the job up");

    // Hard kill — no lock release, no 'failed', no cleanup. Like a pod dying.
    await a.close(true);

    // Worker B: same queue, does complete.
    r.makeWorker(
      async () => {
        started.push(Date.now());
        finished += 1;
      },
      { lockDuration: 1_000, stalledInterval: 1_000, maxStalledCount: 2 },
    );

    await until(() => finished === 1, 30_000, "worker B to reprocess the stalled job");

    // ONE enqueue produced TWO processor executions.
    expect(started.length).toBe(2);
  });
});

// ─── 5. Graceful shutdown ───────────────────────────────────────────────────

describe("real BullMQ — worker.close() drains in-flight work", () => {
  it("waits for the active job to finish rather than dropping it", async () => {
    const r = rig("payout-drain", { attempts: 1 });

    let entered = false;
    let completedBody = false;

    const w = r.makeWorker(async () => {
      entered = true;
      await sleep(750);
      completedBody = true;
      return "ok";
    });

    await r.queue.add("fund", { payCycleId: "pc_drain" });
    await until(() => entered, 15_000, "the processor to start");

    // Non-forced close must BLOCK until the in-flight job body returns.
    await w.close();
    expect(completedBody).toBe(true);

    await until(
      async () => (await r.queue.getCompletedCount()) === 1,
      10_000,
      "the drained job to be recorded completed",
    );
    expect(await r.queue.getFailedCount()).toBe(0);
  });
});

// ─── 6. Delayed jobs ────────────────────────────────────────────────────────

describe("real BullMQ — delayed jobs", () => {
  it("does not run before the delay elapses, then runs exactly once", async () => {
    const r = rig("payout-delayed", { attempts: 1 });
    const runs: number[] = [];

    r.makeWorker(async () => {
      runs.push(Date.now());
    });

    const enqueuedAt = Date.now();
    await r.queue.add("reminder", { postId: "p1" }, { delay: 900 });

    // Still pending well before the delay is up.
    await sleep(400);
    expect(runs).toHaveLength(0);
    expect(await r.queue.getDelayedCount()).toBe(1);

    await until(() => runs.length === 1, 15_000, "the delayed job to run");
    expect(runs[0] - enqueuedAt).toBeGreaterThanOrEqual(800);

    await sleep(1_000);
    expect(runs).toHaveLength(1);
  });
});
