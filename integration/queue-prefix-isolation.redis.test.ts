/**
 * Real-Redis proof that the dev namespace and the production namespace cannot
 * see each other's jobs — the whole point of `getQueuePrefix()`.
 *
 * Runs against the disposable local redis-server booted by
 * `integration/redis-global-setup.ts` (port 63799). NEVER production Redis:
 * `integration/redis.ts` refuses any non-loopback or `rediss://` host.
 */
import { describe, it, expect } from "vitest";
import { Queue, Worker } from "bullmq";
import { testQueueConnection, testWorkerConnection, testPrefix } from "./redis";

const QUEUE = "publish-post";

async function waitFor(fn: () => boolean, ms = 5_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!fn() && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe("BullMQ prefix isolation (dev namespace vs production namespace)", () => {
  it("a job enqueued in the dev namespace is INVISIBLE to a consumer on the production namespace, and vice versa", async () => {
    // Two namespaces, same queue NAME and same Redis — exactly the situation
    // `.env.local` creates by pointing REDIS_URL at production.
    const prodPrefix = testPrefix("prod");
    const devPrefix = testPrefix("dev");

    const prodQueue = new Queue(QUEUE, { connection: testQueueConnection(), prefix: prodPrefix });
    const devQueue = new Queue(QUEUE, { connection: testQueueConnection(), prefix: devPrefix });

    const seenByProd: string[] = [];
    const seenByDev: string[] = [];
    const prodWorker = new Worker(
      QUEUE,
      async (job) => { seenByProd.push(job.data.origin); },
      { connection: testWorkerConnection(), prefix: prodPrefix },
    );
    const devWorker = new Worker(
      QUEUE,
      async (job) => { seenByDev.push(job.data.origin); },
      { connection: testWorkerConnection(), prefix: devPrefix },
    );

    try {
      await devQueue.add(QUEUE, { origin: "laptop" });
      await prodQueue.add(QUEUE, { origin: "vercel-production" });

      await waitFor(() => seenByProd.length > 0 && seenByDev.length > 0);

      // The laptop's publish job NEVER reaches the production worker.
      expect(seenByProd).toEqual(["vercel-production"]);
      expect(seenByDev).toEqual(["laptop"]);

      // And each namespace's counters only ever saw its own job.
      expect((await prodQueue.getJobCounts()).completed).toBe(1);
      expect((await devQueue.getJobCounts()).completed).toBe(1);
    } finally {
      await Promise.all([
        prodWorker.close(true).catch(() => {}),
        devWorker.close(true).catch(() => {}),
      ]);
      await prodQueue.obliterate({ force: true }).catch(() => {});
      await devQueue.obliterate({ force: true }).catch(() => {});
      await Promise.all([prodQueue.close().catch(() => {}), devQueue.close().catch(() => {})]);
    }
  });
});
