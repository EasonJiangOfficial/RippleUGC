/**
 * worker/public-handle-first-scrape.ts consumes the first-scrape queue and runs
 * the tick's own per-account step, in first-scrape mode, for the job's account.
 */
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ worker: vi.fn(), refresh: vi.fn() }));
vi.mock("bullmq", () => ({
  Worker: function (this: unknown, ...args: unknown[]) {
    mocks.worker(...args);
    return { on: vi.fn() };
  },
}));
vi.mock("@/lib/redis-connection", () => ({ getQueuePrefix: () => "bull-test", getWorkerConnection: () => ({}) }));
vi.mock("@/lib/queue", () => ({ PUBLIC_HANDLE_FIRST_SCRAPE_QUEUE: "public-handle-first-scrape" }));
vi.mock("@/lib/sync/public-handle-refresh", () => ({ refreshOnePublicHandleAccount: mocks.refresh }));

const mod = await import("../public-handle-first-scrape");

describe("public-handle-first-scrape worker", () => {
  it("listens on the first-scrape queue, one job at a time, under the namespaced prefix", () => {
    expect(mocks.worker).toHaveBeenCalledTimes(1);
    const [queue, processor, opts] = mocks.worker.mock.calls[0];
    expect(queue).toBe("public-handle-first-scrape");
    expect(processor).toBe(mod.processPublicHandleFirstScrape);
    expect(opts).toMatchObject({ prefix: "bull-test", concurrency: 1 });
  });

  it("runs the one-account step in first-scrape mode for the job's account", async () => {
    mocks.refresh.mockResolvedValue({ outcome: "ok", discovered: 3, updated: 0 });
    await expect(mod.processPublicHandleFirstScrape({ data: { accountId: "acc-9" } })).resolves.toEqual({
      outcome: "ok",
      discovered: 3,
      updated: 0,
    });
    expect(mocks.refresh).toHaveBeenCalledWith("acc-9", { mode: "first-scrape", source: "first-scrape" });
  });
});
