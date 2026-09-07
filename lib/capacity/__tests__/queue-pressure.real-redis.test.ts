import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Queue } from "bullmq";
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
import { collectQueuePressure } from "../queue-pressure";
const enabled = process.env.CAPACITY_LOCAL_REDIS_PROOF === "1";
// Deliberately fixed disposable local port: no production URL is accepted.
const queues: Queue[] = [];
const make = () => {
  const q = new Queue(`capacity-proof-${Date.now()}-${queues.length}`, { connection: { host: "127.0.0.1", port: 6395 }, prefix: "capacity-test" });
  queues.push(q); return q;
};
describe.skipIf(!enabled)("real BullMQ ready-age contract (disposable localhost:6395)", () => {
  afterAll(async () => { for (const q of queues) { await q.obliterate({ force: true }); await q.close(); } });
  it("observes FIFO head, scans priority order, and ignores future delayed work", async () => {
    const now = Date.now();
    const q = make();
    await q.add("old", {}, { timestamp: now - 15 * 60_000 });
    await q.add("fresh", {}, { timestamp: now });
    expect((await collectQueuePressure(q, now)).metric.used).toBe(15);
    const p = make();
    await p.add("new-priority", {}, { priority: 1, timestamp: now });
    await p.add("old-priority", {}, { priority: 10, timestamp: now - 10 * 60_000 });
    expect((await collectQueuePressure(p, now)).metric.used).toBe(10);
    const delayed = make();
    await delayed.add("tomorrow", {}, { delay: 24 * 3600_000 });
    expect((await collectQueuePressure(delayed, now)).metric.used).toBe(0);
  });
  it("actual promotion retains delay intent and starts observed ready age at zero", async () => {
    const now = Date.now();
    const q = make();
    const j = await q.add("promote", {}, { timestamp: now - 2 * 3600_000, delay: 3 * 3600_000 });
    await j.promote();
    const sample = await collectQueuePressure(q, now);
    expect(sample.metric).toMatchObject({ used: 0, estimated: true });
    expect((await collectQueuePressure(q, now + 600_000, sample.observation)).metric.used).toBe(10);
  });
  it("reads due score after changeDelay and never interprets old enqueue time as overdue", async () => {
    const now = Date.now();
    const q = make();
    const j = await q.add("reschedule", {}, { timestamp: now - 2 * 3600_000, delay: 3 * 3600_000 });
    await j.changeDelay(60 * 60_000);
    expect((await collectQueuePressure(q, now)).metric.used).toBe(0);
    const due = make();
    await due.add("due", {}, { timestamp: now - 20 * 60_000, delay: 10 * 60_000 });
    expect((await collectQueuePressure(due, now)).metric.used).toBeCloseTo(10, 2);
  });
});
