import { beforeEach, expect, it, vi } from "vitest";
const add = vi.hoisted(() => vi.fn());
vi.mock("bullmq", () => ({ Queue: class { add = add } }));
import { enqueueAccountRetry, deferFailedAccount } from "../account-retry";
const data = () => ({ accountId: "account", userId: "owner", providerAccountId: "provider", platformUserId: "native", campaignId: "campaign", cycle: "2026-09-07", attempt: 1, notBefore: Date.now() + 3_600_000 });
beforeEach(() => vi.clearAllMocks());
it("deduplicates the same account/cycle/attempt and persists its delay", async () => {
  const first = data(); await enqueueAccountRetry(first); await enqueueAccountRetry(first);
  expect(add.mock.calls[0][2].jobId).toBe(add.mock.calls[1][2].jobId);
  expect(add.mock.calls[0][2].delay).toBeGreaterThan(3_590_000);
  await enqueueAccountRetry({ ...first, attempt: 2 });
  expect(add.mock.calls[2][2].jobId).not.toBe(add.mock.calls[0][2].jobId);
});
it("never enqueues retired or partner rails", async () => {
  await deferFailedAccount({ provider: "PARTNER" } as any, Date.now(), "day");
  await deferFailedAccount({ provider: "POST_FOR_ME", providerAccountId: "id", disconnectedAt: new Date() } as any, Date.now(), "day");
  expect(add).not.toHaveBeenCalled();
});
