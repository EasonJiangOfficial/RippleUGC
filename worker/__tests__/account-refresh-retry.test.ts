import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ find: vi.fn(), sync: vi.fn(), enqueue: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { connectedAccount: { findUnique: mocks.find } } }));
vi.mock("@/lib/providers", () => ({ syncPostsForAccount: mocks.sync }));
vi.mock("@/lib/refresh/account-recovery", async importOriginal => ({
  ...(await importOriginal<typeof import("@/lib/refresh/account-recovery")>()),
  updateAccountRetryData: async (job: { data: object; updateData: (data: object) => Promise<void> }, _token: string, patch: object) => job.updateData({ ...job.data, ...patch }),
}));
vi.mock("@/lib/refresh/account-retry", () => ({ ACCOUNT_RETRY_QUEUE: "failed-account-refresh", MAX_ACCOUNT_RETRIES: 3, enqueueAccountRetry: mocks.enqueue }));
import { processAccountRefreshRetry, processAccountRetryJob } from "../account-refresh-retry";
import { SyncCancelledBeforeMetrics } from "@/lib/providers/sync-cancellation";
import type { Job } from "bullmq";
import { PfmFeedRetryDeferred } from "@/lib/providers/pfm-feed-retry";
const data = () => ({ accountId: "account", userId: "owner", providerAccountId: "provider", platformUserId: "native", campaignId: "campaign", cycle: "2026-09-07", attempt: 1, notBefore: 0 });
beforeEach(() => {
  vi.resetAllMocks(); mocks.find.mockResolvedValue({ id: "account", userId: "owner", provider: "POST_FOR_ME", providerAccountId: "provider", platformUserId: "native", campaignId: "campaign", disconnectedAt: null });
  mocks.sync.mockResolvedValue({ synced: 4, errors: 0 });
});
it("refreshes only the single fresh eligible account and never retries success", async () => {
  expect(await processAccountRefreshRetry(data())).toEqual({ synced: 4 });
  expect(mocks.find).toHaveBeenCalledWith({ where: { id: "account" } });
  expect(mocks.sync).toHaveBeenCalledTimes(1); expect(mocks.enqueue).not.toHaveBeenCalled();
});
it.each([{ userId: "other" }, { provider: "PARTNER" }, { providerAccountId: "reconnected" }, { campaignId: "moved" }, { platformUserId: "other" }, { disconnectedAt: new Date() }])("skips changed account identity: %j", async change => {
  mocks.find.mockResolvedValue({ ...(await mocks.find()), ...change });
  expect(await processAccountRefreshRetry(data())).toEqual({ skipped: true }); expect(mocks.sync).not.toHaveBeenCalled();
});
it("does not call provider before its deadline", async () => {
  await expect(processAccountRefreshRetry({ ...data(), notBefore: Date.now() + 60_000 })).rejects.toThrow("before provider deadline");
  expect(mocks.sync).not.toHaveBeenCalled();
});
it("persists the next retry deadline without sleeping and stops at three attempts", async () => {
  const notBefore = Date.now() + 3_600_000;
  mocks.sync.mockRejectedValue(new PfmFeedRetryDeferred(notBefore));
  expect(await processAccountRefreshRetry(data())).toEqual({ deferred: true });
  expect(mocks.enqueue).toHaveBeenCalledWith({ ...data(), attempt: 2, notBefore });
  mocks.enqueue.mockClear();
  await expect(processAccountRefreshRetry({ ...data(), attempt: 3 })).rejects.toThrow();
  expect(mocks.enqueue).not.toHaveBeenCalled();
});
it("does not retry permanent failures or conceal a failed durable enqueue", async () => {
  mocks.sync.mockRejectedValueOnce(new Error("credentials rejected"));
  await expect(processAccountRefreshRetry(data())).rejects.toThrow("credentials rejected");
  expect(mocks.enqueue).not.toHaveBeenCalled();
  mocks.sync.mockRejectedValueOnce(new PfmFeedRetryDeferred(Date.now() + 60_000));
  mocks.enqueue.mockRejectedValueOnce(new Error("queue unavailable"));
  await expect(processAccountRefreshRetry(data())).rejects.toThrow("queue unavailable");
});
it("never blindly replays a stalled writing-phase job", async () => {
  await expect(processAccountRefreshRetry({ ...data(), phase: "writing" })).rejects.toThrow("explicit recovery");
  expect(mocks.sync).not.toHaveBeenCalled();
});
it("revalidates ownership after feed preparation, before allowing writes", async () => {
  const write = vi.fn();
  mocks.sync.mockImplementation(async (_account, options) => { await options.beforeMetricsWrite(); write(); return { synced: 1, errors: 0 }; });
  mocks.find.mockResolvedValueOnce(await mocks.find()).mockResolvedValueOnce({ userId: "new-owner" });
  await expect(processAccountRefreshRetry(data())).rejects.toThrow("changed during refresh");
  expect(write).not.toHaveBeenCalled();
});
it("durably delays the same prewrite job on shutdown without spending another attempt", async () => {
  mocks.sync.mockRejectedValue(new SyncCancelledBeforeMetrics());
  const job = { data: data(), updateData: vi.fn(), moveToDelayed: vi.fn() };
  await expect(processAccountRetryJob(job as unknown as Job, "lock-token", new AbortController().signal)).rejects.toThrow("bullmq:movedToDelayed");
  expect(job.updateData).toHaveBeenCalledWith(expect.objectContaining({ attempt: 1, notBefore: expect.any(Number) }));
  expect(job.moveToDelayed).toHaveBeenCalledWith(expect.any(Number), "lock-token");
  expect(mocks.enqueue).not.toHaveBeenCalled();
});
