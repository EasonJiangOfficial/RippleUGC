/**
 * The tracking-only first-scrape queue (lib/queue.ts): one job per account,
 * so a double click or a retry while the job waits collapses onto it, and the
 * id is freed when the job ends (a later re-point can queue its own scrape).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const live = vi.hoisted(() => ({ ids: new Set<string>(), adds: [] as unknown[][], options: new Map<string, unknown>() }));
vi.mock("bullmq", () => {
  // BullMQ's contract for a custom jobId: add() with an id that still exists is a no-op.
  function Queue(this: { name: string }, name: string, opts: unknown) {
    this.name = name;
    live.options.set(name, opts);
  }
  Queue.prototype.add = vi.fn(async (...args: unknown[]) => {
    live.adds.push(args);
    const id = (args[2] as { jobId: string }).jobId;
    if (id.includes(":")) throw new Error("Custom Id cannot contain :");
    if (live.ids.has(id)) return { id, duplicate: true };
    live.ids.add(id);
    return { id };
  });
  return { Queue };
});
vi.mock("@/lib/redis-connection", () => ({
  getQueuePrefix: () => "bull-test",
  getRedisConnection: vi.fn().mockReturnValue({}),
}));
vi.mock("@/lib/inspiration/ask", () => ({}));

const {
  PUBLIC_HANDLE_FIRST_SCRAPE_QUEUE,
  enqueuePublicHandleFirstScrape,
  publicHandleFirstScrapeJobId,
} = await import("@/lib/queue");

beforeEach(() => {
  live.ids.clear();
  live.adds.length = 0;
});

describe("enqueuePublicHandleFirstScrape", () => {
  it("one deterministic, colon-free job id per account", () => {
    expect(publicHandleFirstScrapeJobId("acc-1")).toBe("public-handle-first-acc-1");
    expect(publicHandleFirstScrapeJobId("acc-1")).toBe(publicHandleFirstScrapeJobId("acc-1"));
    expect(publicHandleFirstScrapeJobId("acc-2")).not.toBe(publicHandleFirstScrapeJobId("acc-1"));
  });

  it("a double click collapses onto one job; another account gets its own", async () => {
    await enqueuePublicHandleFirstScrape("acc-1");
    await enqueuePublicHandleFirstScrape("acc-1");
    await enqueuePublicHandleFirstScrape("acc-2");
    expect(live.adds.map((a) => (a[2] as { jobId: string }).jobId)).toEqual([
      "public-handle-first-acc-1",
      "public-handle-first-acc-1",
      "public-handle-first-acc-2",
    ]);
    expect([...live.ids]).toEqual(["public-handle-first-acc-1", "public-handle-first-acc-2"]);
    expect(live.adds[0][1]).toEqual({ accountId: "acc-1" });
  });

  it("one attempt, and the id is freed when the job ends", () => {
    expect(PUBLIC_HANDLE_FIRST_SCRAPE_QUEUE).toBe("public-handle-first-scrape");
    expect(live.options.get("public-handle-first-scrape")).toMatchObject({
      prefix: "bull-test",
      defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: true },
    });
  });
});
