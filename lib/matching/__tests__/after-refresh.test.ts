import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const queue = vi.hoisted(() => ({ add: vi.fn(), getJob: vi.fn() }));
vi.mock("@/lib/queue", () => ({ matchQueue: queue }));

import { awaitMatchJobs, enqueueFreshMatch, freshMatchJobId } from "../after-refresh";

let now: number;
const sleep = vi.fn(async (ms: number) => { now += ms; });
beforeEach(() => {
  vi.resetAllMocks();
  now = 1000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  sleep.mockImplementation(async (ms: number) => { now += ms; });
  queue.add.mockResolvedValue(undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("fresh matching after refresh", () => {
  it("never reuses an id across calls in the same millisecond", async () => {
    vi.useFakeTimers();
    const first = freshMatchJobId("u1", 123);
    const second = freshMatchJobId("u1", 123);
    expect(first).toMatch(/^match-refresh-u1-123-[a-f0-9]{8}$/);
    expect(second).not.toBe(first);
    const id = await enqueueFreshMatch("u1", "match-after-refresh");
    expect(queue.add).toHaveBeenCalledExactlyOnceWith("match-after-refresh", { userId: "u1" }, { jobId: id });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("logs enqueue errors and returns null", async () => {
    vi.useFakeTimers();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    queue.add.mockRejectedValue(new Error("unavailable"));
    await expect(enqueueFreshMatch("u1", "refresh")).resolves.toBeNull();
    expect(log).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("returns null after 5000ms when enqueue never settles", async () => {
    vi.useFakeTimers();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    queue.add.mockReturnValue(new Promise(() => {}));
    const enqueue = enqueueFreshMatch("u1", "refresh");
    const settled = vi.fn();
    void enqueue.then(settled);

    await vi.advanceTimersByTimeAsync(4999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledExactlyOnceWith(null);
    await expect(enqueue).resolves.toBeNull();
    expect(log).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("awaitMatchJobs", () => {
  it("polls until completed and counts failed and evicted jobs", async () => {
    const state = vi.fn().mockResolvedValueOnce("active").mockResolvedValue("completed");
    queue.getJob.mockImplementation(async (id: string) => id === "evicted" ? null : {
      getState: id === "success" ? state : async () => "failed",
    });
    expect(await awaitMatchJobs(["success", "failed", "evicted"], { timeoutMs: 5000, sleep })).toEqual({ completed: 2, failed: 1, pending: 0 });
    expect(sleep).toHaveBeenCalledExactlyOnceWith(1000);
    expect(queue.getJob.mock.calls.map(([id]) => id)).toEqual(["success", "failed", "evicted", "success"]);
  });

  it.each(["completed", "failed", "missing"])("returns immediately on %s", async (state) => {
    vi.useFakeTimers();
    queue.getJob.mockResolvedValue(state === "missing" ? null : { getState: async () => state });
    expect(await awaitMatchJobs(["job"], { timeoutMs: 5000, sleep })).toEqual({ completed: state === "failed" ? 0 : 1, failed: state === "failed" ? 1 : 0, pending: 0 });
    expect(sleep).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("returns on timeout, capping the last sleep", async () => {
    queue.getJob.mockResolvedValue({ getState: async () => "active" });
    expect(await awaitMatchJobs(["job"], { timeoutMs: 2500, sleep })).toEqual({ completed: 0, failed: 0, pending: 1 });
    expect(sleep.mock.calls).toEqual([[1000], [1000], [500]]);
    expect(now).toBe(3500);
  });

  it("honors the earlier request deadline and poll interval", async () => {
    queue.getJob.mockResolvedValue({ getState: async () => "waiting" });
    expect(await awaitMatchJobs(["job"], { timeoutMs: 45_000, deadline: 1700, pollMs: 400, sleep })).toEqual({ completed: 0, failed: 0, pending: 1 });
    expect(sleep.mock.calls).toEqual([[400], [300]]);
    expect(now).toBe(1700);
  });

  it.each(["getJob", "getState"])("returns pending jobs at the deadline when %s never settles", async (method) => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    if (method === "getJob") queue.getJob.mockReturnValue(new Promise(() => {}));
    else queue.getJob.mockResolvedValue({ getState: () => new Promise(() => {}) });
    const wait = awaitMatchJobs(["job"], { timeoutMs: 5000, deadline: now + 700, sleep });
    const settled = vi.fn();
    void wait.then(settled);

    await vi.advanceTimersByTimeAsync(699);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledExactlyOnceWith({ completed: 0, failed: 0, pending: 1 });
    await expect(wait).resolves.toEqual({ completed: 0, failed: 0, pending: 1 });
    expect(sleep).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps terminal counts when another job is still pending at timeout", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    queue.getJob.mockImplementation((id: string) => id === "pending"
      ? new Promise(() => {})
      : Promise.resolve({ getState: async () => id }));
    const wait = awaitMatchJobs(["completed", "failed", "pending"], { timeoutMs: 500, sleep });

    await vi.advanceTimersByTimeAsync(500);
    await expect(wait).resolves.toEqual({ completed: 1, failed: 1, pending: 1 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not poll after an expired deadline", async () => {
    expect(await awaitMatchJobs(["job"], { timeoutMs: 45_000, deadline: 999, sleep })).toEqual({ completed: 0, failed: 0, pending: 1 });
    expect(queue.getJob).not.toHaveBeenCalled();
  });

  it("leaves unreadable jobs pending and never throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    queue.getJob.mockRejectedValue(new Error("unavailable"));
    expect(await awaitMatchJobs(["job"], { timeoutMs: 1000, sleep })).toEqual({ completed: 0, failed: 0, pending: 1 });
    sleep.mockRejectedValue(new Error("interrupted"));
    await expect(awaitMatchJobs(["job"], { timeoutMs: 1000, sleep })).resolves.toEqual({ completed: 0, failed: 0, pending: 1 });
  });

  it("returns immediately for no jobs", async () => {
    expect(await awaitMatchJobs([], { timeoutMs: 1000, sleep })).toEqual({ completed: 0, failed: 0, pending: 0 });
    expect(queue.getJob).not.toHaveBeenCalled();
  });
});
