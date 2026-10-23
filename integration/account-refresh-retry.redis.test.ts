import { afterAll, afterEach, expect, it, vi } from "vitest";
import { QueueEvents, Worker } from "bullmq";
const sync = vi.hoisted(() => vi.fn().mockResolvedValue({ synced: 1, errors: 0 }));
vi.mock("@/lib/prisma", () => ({ prisma: { connectedAccount: { findUnique: async () => ({ id: "account", userId: "owner", provider: "POST_FOR_ME", providerAccountId: "provider", platformUserId: "native", campaignId: null, disconnectedAt: null }) } } }));
vi.mock("@/lib/providers", () => ({ syncPostsForAccount: sync }));
vi.mock("@/lib/redis-connection", async () => {
  const { testQueueConnection, testWorkerConnection, testPrefix } = await import("./redis");
  const prefix = testPrefix("account-retry");
  return { getRedisConnection: testQueueConnection, getWorkerConnection: testWorkerConnection, getQueuePrefix: () => prefix };
});
import { getRedisConnection, getWorkerConnection, getQueuePrefix } from "@/lib/redis-connection";
import { updateAccountRetryData } from "@/lib/refresh/account-recovery";
import { ACCOUNT_RETRY_QUEUE, accountRetryQueue, enqueueAccountRetry } from "@/lib/refresh/account-retry";
import { startAccountRefreshRetryWorker } from "@/worker/account-refresh-retry";
import { SyncCancelledBeforeMetrics } from "@/lib/providers/sync-cancellation";
const queue = accountRetryQueue();
const events = new QueueEvents(ACCOUNT_RETRY_QUEUE, { connection: getRedisConnection(), prefix: getQueuePrefix() });
let worker: ReturnType<typeof startAccountRefreshRetryWorker> | undefined;
afterEach(async () => {
  await worker?.close(); worker = undefined;
  await queue.obliterate({ force: true });
  sync.mockClear();
});
afterAll(async () => {
  await worker?.close(); await events.close();
  // The mocked connection module uses this run's private testPrefix only.
  await queue.obliterate({ force: true }); await queue.close();
});
it("shutdown durably returns an active preparation to the same delayed job", async () => {
  await worker?.close();
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  sync.mockImplementationOnce(async (_account, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener("abort", () => reject(new SyncCancelledBeforeMetrics()), { once: true });
    started();
  }));
  const data = { accountId: "account", userId: "owner", providerAccountId: "provider", platformUserId: "native", campaignId: null, cycle: "shutdown-day", attempt: 1, notBefore: 0 };
  await enqueueAccountRetry(data);
  worker = startAccountRefreshRetryWorker();
  await ready;
  await worker.shutdown();
  const jobs = await queue.getJobs(["delayed"]);
  expect(jobs).toHaveLength(1);
  expect(jobs[0].data).toMatchObject({ cycle: "shutdown-day", attempt: 1 });
  expect(jobs[0].data.phase).toBeUndefined();
  expect(jobs[0].data.notBefore).toBeGreaterThan(Date.now());
  expect(jobs[0].attemptsMade).toBe(0);
});
it("persists delayed work before consumer startup, dedupes it, and never replays completed success", async () => {
  await events.waitUntilReady();
  const data = { accountId: "account", userId: "owner", providerAccountId: "provider", platformUserId: "native", campaignId: null, cycle: "test-day", attempt: 1, notBefore: Date.now() + 1500 };
  await enqueueAccountRetry(data); await enqueueAccountRetry(data);
  const jobs = await queue.getJobs(["delayed"]);
  expect(jobs).toHaveLength(1); expect(sync).not.toHaveBeenCalled();
  worker = startAccountRefreshRetryWorker();
  expect(await jobs[0].waitUntilFinished(events, 10_000)).toEqual({ synced: 1 });
  expect(sync).toHaveBeenCalledTimes(1);
  await enqueueAccountRetry(data);
  expect(await queue.getJobCounts("delayed", "waiting", "completed")).toMatchObject({ delayed: 0, waiting: 0, completed: 1 });
});
it("fences stale leases, immutable snapshots and monotone item checkpoints in real Redis", async () => {
  const data = { accountId: "account", userId: "owner", providerAccountId: "provider", platformUserId: "native", campaignId: null, cycle: "lease-day", attempt: 1, notBefore: 0 };
  await enqueueAccountRetry(data);
  const jobs = await queue.getJobs(["waiting"]);
  const consumer = new Worker(ACCOUNT_RETRY_QUEUE, async (job, token) => {
    await expect(updateAccountRetryData(job, "stale-lease", { prepared: "wrong" })).rejects.toThrow("lease lost");
    await updateAccountRetryData(job, token, { prepared: "immutable", nextItem: 2 });
    await expect(updateAccountRetryData(job, token, { prepared: "replacement" })).rejects.toThrow("immutable");
    await updateAccountRetryData(job, token, { nextItem: 1 });
    expect(job.data.prepared).toBe("immutable"); expect(job.data.nextItem).toBe(2);
    return true;
  }, { connection: getWorkerConnection(), prefix: getQueuePrefix() });
  try { expect(await jobs[0].waitUntilFinished(events, 10_000)).toBe(true); }
  finally { await consumer.close(); }
});
