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
afterEach(() => vi.restoreAllMocks());

describe("fresh matching after refresh", () => {
  it("never reuses an id across calls in the same millisecond", async () => {
    const first = freshMatchJobId("u1", 123);
    const second = freshMatchJobId("u1", 123);
    expect(first).toMatch(/^match-refresh-u1-123-[a-f0-9]{8}$/);
    expect(second).not.toBe(first);
    const id = await enqueueFreshMatch("u1", "match-after-refresh");
    expect(queue.add).toHaveBeenCalledExactlyOnceWith("match-after-refresh", { userId: "u1" }, { jobId: id });
  });

  it("logs enqueue errors and returns null", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    queue.add.mockRejectedValue(new Error("unavailable"));
    await expect(enqueueFreshMatch("u1", "refresh")).resolves.toBeNull();
    expect(log).toHaveBeenCalledOnce();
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
    queue.getJob.mockResolvedValue(state === "missing" ? null : { getState: async () => state });
    expect(await awaitMatchJobs(["job"], { timeoutMs: 5000, sleep })).toEqual({ completed: state === "failed" ? 0 : 1, failed: state === "failed" ? 1 : 0, pending: 0 });
    expect(sleep).not.toHaveBeenCalled();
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
