/**
 * enqueueFilmstrip (lib/queue.ts) — the failed-corpse swap under a race, and
 * the rerun count the route caps on.
 *
 * Two picker instances (the composer batch list renders one per item) can poll
 * the same video at the same moment just after the retry cooldown. Both see the
 * old failed job; the first swaps it, a worker locks the fresh job, and the
 * second caller's `remove()` throws "locked by another worker". That used to
 * reach the route uncaught, so the GET 500'd and the picker said "failed".
 */
import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";

vi.mock("bullmq", () => {
  function Queue() {}
  Queue.prototype.getJob = vi.fn();
  Queue.prototype.add = vi.fn();
  return { Queue };
});

vi.mock("@/lib/redis-connection", () => ({
  getQueuePrefix: () => "bull-test",
  getRedisConnection: vi.fn().mockReturnValue({}),
}));

vi.mock("@/lib/inspiration/ask", () => ({}));

const { filmstripQueue, enqueueFilmstrip } = await import("@/lib/queue");

let addMock: Mock;

beforeEach(() => {
  addMock = filmstripQueue.add as Mock;
  addMock.mockReset();
});

describe("enqueueFilmstrip", () => {
  it("does not throw when a concurrent caller already replaced the corpse", async () => {
    // The handle add() returned is the OLD failed job; by the time this caller
    // removes it, the other caller's fresh job holds the id and is active.
    const states = ["failed", "active"];
    const job = {
      getState: vi.fn(async () => states.shift() ?? "active"),
      remove: vi.fn(async () => {
        throw new Error("Job filmstrip-vid-1 could not be removed because it is locked by another worker");
      }),
    };
    addMock.mockResolvedValue(job);

    await expect(enqueueFilmstrip("vid-1")).resolves.toBeUndefined();
    expect(addMock).toHaveBeenCalledTimes(1);
  });

  it("still throws when the corpse is really still there", async () => {
    const job = {
      getState: vi.fn(async () => "failed"),
      remove: vi.fn(async () => {
        throw new Error("redis down");
      }),
    };
    addMock.mockResolvedValue(job);

    await expect(enqueueFilmstrip("vid-1")).rejects.toThrow("redis down");
  });

  it("carries the rerun number in the job data, and nothing extra on a first ask", async () => {
    addMock.mockResolvedValue({ getState: async () => "waiting" });

    await enqueueFilmstrip("vid-1");
    await enqueueFilmstrip("vid-1", 2);

    expect(addMock.mock.calls[0][1]).toEqual({ videoId: "vid-1" });
    expect(addMock.mock.calls[1][1]).toEqual({ videoId: "vid-1", reruns: 2 });
  });
});
