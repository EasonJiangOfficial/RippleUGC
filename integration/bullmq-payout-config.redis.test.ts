import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Queue, Worker } from "bullmq";
import { resolveTestRedisUrl, testPrefix, testQueueConnection } from "./redis";

/**
 * Pins the REAL production payout-queue configuration against a REAL Redis (#75).
 *
 * The other file (`bullmq-payout.redis.test.ts`) proves what BullMQ 5.81 DOES
 * with a given set of options; this one proves those are the options production
 * actually ships. It imports the genuine `lib/queue.ts` module — not a copy —
 * so drifting `attempts`/`backoff`/`removeOnComplete` on a payout queue breaks a
 * test instead of silently changing money behaviour.
 *
 * `REDIS_URL` is pointed at the disposable test Redis BEFORE the import, because
 * `lib/queue.ts` constructs all 23 queues at module load via
 * `getRedisConnection()` (lib/redis-connection.ts:27).
 */

type QueueModule = typeof import("@/lib/queue");
let queues: QueueModule;

beforeAll(async () => {
  // resolveTestRedisUrl() throws unless this is unmistakably a local/CI Redis.
  process.env.REDIS_URL = resolveTestRedisUrl();
  queues = await import("@/lib/queue");
});

afterAll(async () => {
  // lib/queue.ts opens a connection per queue; close them all or vitest hangs.
  await Promise.all(
    Object.values(queues ?? {})
      .filter((v): v is Queue => v instanceof Queue)
      .map((q) => q.close().catch(() => {})),
  );
});

describe("production payout queues — pinned defaultJobOptions", () => {
  it("stripe-connect-payouts (lib/queue.ts:276) keeps its retry + retention shape", () => {
    const q = queues.stripeConnectPayoutQueue;
    expect(q.name).toBe("stripe-connect-payouts");
    expect(q.opts.defaultJobOptions).toEqual({
      attempts: 5,
      backoff: { type: "exponential", delay: 60_000 },
      removeOnComplete: { count: 500 },
      removeOnFail: { count: 1_000 },
    });
  });

  it("wise-batch-payouts (lib/queue.ts:295) keeps its retry + retention shape", () => {
    const q = queues.wiseBatchPayoutQueue;
    expect(q.name).toBe("wise-batch-payouts");
    expect(q.opts.defaultJobOptions).toEqual({
      attempts: 5,
      backoff: { type: "exponential", delay: 60_000 },
      removeOnComplete: { count: 500 },
      removeOnFail: { count: 1_000 },
    });
  });

  /**
   * Documents the finite dedup window that `removeOnComplete: { count: N }`
   * creates. A payout jobId (`stripe-connect-fund-<payCycleId>`,
   * `wise-batch-<payCycleId>`) only suppresses a duplicate enqueue while the
   * completed record still exists; after N newer completions it is evicted and
   * the same jobId becomes addable again. See the eviction test in
   * `bullmq-payout.redis.test.ts` for the live proof.
   */
  it("documents that the jobId dedup window is bounded by removeOnComplete.count", () => {
    for (const q of [
      queues.stripeConnectPayoutQueue,
      queues.wiseBatchPayoutQueue,
    ]) {
      const removeOnComplete = q.opts.defaultJobOptions?.removeOnComplete;
      expect(removeOnComplete).toBeTypeOf("object");
      // Finite, therefore evictable, therefore dedup is NOT permanent.
      expect((removeOnComplete as { count: number }).count).toBeGreaterThan(0);
      expect(Number.isFinite((removeOnComplete as { count: number }).count)).toBe(true);
    }
  });
});

describe("worker connection options — the getRedisConnection/getWorkerConnection split", () => {
  /**
   * Both payout workers pass `getRedisConnection()` (worker/index.ts:2151 and
   * :2222), NOT `getWorkerConnection()` — so `maxRetriesPerRequest: null` is
   * absent, which lib/redis-connection.ts:6-8 calls out as a latent bug.
   *
   * This test pins WHY that is benign in 5.81: because the repo passes a plain
   * options OBJECT rather than a constructed IORedis instance, BullMQ builds the
   * client itself and force-sets `maxRetriesPerRequest = null` for blocking
   * connections (node_modules/bullmq/dist/cjs/classes/redis-connection.js:47-55).
   * The throwing branch (:72, `deprecationMessage`) only applies to a passed-in
   * INSTANCE. If anyone ever switches these to an IORedis instance, this test is
   * the reminder that the omission stops being harmless.
   */
  it("a Worker built WITHOUT maxRetriesPerRequest still processes a job (options-object path)", async () => {
    const prefix = testPrefix("worker-conn");
    const name = "payout-conn-shape";
    // Exactly the shape getRedisConnection() returns — no maxRetriesPerRequest.
    const connection = testQueueConnection();

    const queue = new Queue(name, { connection, prefix });
    let ran = 0;
    const worker = new Worker(name, async () => { ran += 1; }, {
      connection,
      prefix,
    });

    try {
      await queue.add("fund", { payCycleId: "pc_conn" });
      const deadline = Date.now() + 15_000;
      while (ran === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(ran).toBe(1);
    } finally {
      await worker.close(true).catch(() => {});
      await queue.obliterate({ force: true }).catch(() => {});
      await queue.close().catch(() => {});
    }
  });
});
