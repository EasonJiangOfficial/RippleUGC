import { afterAll, expect, it, vi } from "vitest";
import { QueueEvents } from "bullmq";
const sync = vi.hoisted(() => vi.fn().mockResolvedValue({ synced: 1, errors: 0 }));
vi.mock("@/lib/prisma", () => ({ prisma: { connectedAccount: { findUnique: async () => ({ id: "account", userId: "owner", provider: "POST_FOR_ME", providerAccountId: "provider", platformUserId: "native", campaignId: null, disconnectedAt: null }) } } }));
vi.mock("@/lib/providers", () => ({ syncPostsForAccount: sync }));
vi.mock("@/lib/redis-connection", async () => {
  const { testQueueConnection, testWorkerConnection, testPrefix } = await import("./redis");
  const prefix = testPrefix("account-retry");
  return { getRedisConnection: testQueueConnection, getWorkerConnection: testWorkerConnection, getQueuePrefix: () => prefix };
});
import { getRedisConnection, getQueuePrefix } from "@/lib/redis-connection";
import { ACCOUNT_RETRY_QUEUE, accountRetryQueue, enqueueAccountRetry } from "@/lib/refresh/account-retry";
import { startAccountRefreshRetryWorker } from "@/worker/account-refresh-retry";
const queue = accountRetryQueue();
const events = new QueueEvents(ACCOUNT_RETRY_QUEUE, { connection: getRedisConnection(), prefix: getQueuePrefix() });
let worker: ReturnType<typeof startAccountRefreshRetryWorker> | undefined;
afterAll(async () => {
  await worker?.close(); await events.close();
  // The mocked connection module uses this run's private testPrefix only.
  await queue.obliterate({ force: true }); await queue.close();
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
