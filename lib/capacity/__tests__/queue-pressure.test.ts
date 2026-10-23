import { describe, it, expect, vi } from "vitest";
import type { Queue } from "bullmq";
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
import { collectQueuePressure } from "../queue-pressure";
const now = 1_800_000;
const job = (id: string, timestamp: number, state = "waiting", extra = {}) => ({ id, timestamp, attemptsMade: 0, opts: {}, getState: vi.fn().mockResolvedValue(state), ...extra });
const fixture = () => {
  const redis = { zrange: vi.fn().mockResolvedValue([]), zscore: vi.fn().mockResolvedValue(null) };
  const queue = { name: "publish", getWaiting: vi.fn().mockResolvedValue([]), getPrioritized: vi.fn().mockResolvedValue([]), getPrioritizedCount: vi.fn().mockResolvedValue(0), client: Promise.resolve(redis), toKey: (s: string) => `q:${s}`, getJob: vi.fn() };
  return { redis, queue, read: (at = now, previous = {}) => collectQueuePressure(queue as unknown as Queue, at, previous) };
};
describe("ready queue pressure", () => {
  it("reads the FIFO head, not the newest waiting job", async () => {
    const f = fixture(); f.queue.getWaiting.mockResolvedValue([job("old", now - 900_000)]);
    expect((await f.read()).metric.used).toBe(15);
    expect(f.queue.getWaiting).toHaveBeenCalledWith(0, 0);
  });
  it("excludes future delayed work even if it was enqueued a month ago", async () => {
    const f = fixture(); f.redis.zrange.mockResolvedValue(["later", String((now + 1000) * 4096)]);
    expect((await f.read()).metric.used).toBe(0); expect(f.queue.getJob).not.toHaveBeenCalled();
  });
  it("uses the actual sorted-set due score and excludes rescheduled/stale jobs", async () => {
    const f = fixture(); f.redis.zrange.mockResolvedValue(["due", String((now - 600_000) * 4096)]);
    f.queue.getJob.mockResolvedValue(job("due", 0, "delayed"));
    f.redis.zscore.mockResolvedValue(String((now - 600_000) * 4096));
    expect((await f.read()).metric.used).toBe(10);
    f.redis.zscore.mockResolvedValue(String((now + 1000) * 4096));
    expect((await f.read()).metric.used).toBe(0);
    f.queue.getJob.mockResolvedValue(job("due", 0, "completed"));
    expect((await f.read()).metric.used).toBe(0);
  });
  it("does not use an old enqueue date for promoted/retried waiting jobs", async () => {
    const f = fixture(); f.queue.getWaiting.mockResolvedValue([job("retry", 0, "waiting", { attemptsMade: 1 })]);
    const first = await f.read(); expect(first.metric).toMatchObject({ used: 0, estimated: true });
    const next = await f.read(now + 600_000, first.observation); expect(next.metric.used).toBe(10);
    f.queue.getWaiting.mockResolvedValue([job("retry", 0, "waiting", { attemptsMade: 2 })]);
    expect((await f.read(now + 900_000, next.observation)).metric.used).toBe(0);
  });
  it("priority ordering is not time ordering: scans all within cap, unknown above cap", async () => {
    const f = fixture(); f.queue.getPrioritizedCount.mockResolvedValue(2);
    f.queue.getPrioritized.mockResolvedValue([job("fresh", now, "prioritized"), job("old", now - 600_000, "prioritized")]);
    expect((await f.read()).metric.used).toBe(10);
    f.queue.getPrioritizedCount.mockResolvedValue(101);
    expect((await f.read()).metric.used).toBeNull();
  });
  it("failed reads and stale completed FIFO heads never fabricate pressure", async () => {
    const f = fixture(); f.queue.getWaiting.mockResolvedValue([job("old", 0, "completed")]);
    expect((await f.read()).metric.used).toBe(0);
    f.queue.getWaiting.mockRejectedValue(new Error("offline"));
    expect((await f.read()).metric.used).toBeNull();
  });
});
