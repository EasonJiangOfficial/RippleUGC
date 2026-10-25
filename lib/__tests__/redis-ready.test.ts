import { EventEmitter } from "node:events";
import type IORedis from "ioredis";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isRedisWritable, waitForRedisReady } from "../redis-ready";

type Fake = EventEmitter & { status: string; stream: { writable: boolean } | null; connect: ReturnType<typeof vi.fn> };
function fake(status: string, stream: { writable: boolean } | null = null): Fake {
  return Object.assign(new EventEmitter(), { status, stream, connect: vi.fn(async () => {}) });
}
const opts = { timeoutMs: 1000, label: "Test Redis" };
afterEach(() => vi.useRealTimers());

describe("isRedisWritable mirrors ioredis's no-offline-queue check", () => {
  it("only a ready client with a writable socket is writable", () => {
    expect(isRedisWritable(fake("ready", { writable: true }) as unknown as IORedis)).toBe(true);
    expect(isRedisWritable(fake("ready", { writable: false }) as unknown as IORedis)).toBe(false);
    expect(isRedisWritable(fake("ready", null) as unknown as IORedis)).toBe(false);
    for (const status of ["wait", "connecting", "connect", "reconnecting", "close", "end"]) {
      expect(isRedisWritable(fake(status, { writable: true }) as unknown as IORedis)).toBe(false);
    }
  });
});

describe("waitForRedisReady", () => {
  it("resolves at once for a writable client without connecting", async () => {
    const redis = fake("ready", { writable: true });
    await waitForRedisReady(redis as unknown as IORedis, opts);
    expect(redis.connect).not.toHaveBeenCalled();
    expect(redis.listenerCount("ready")).toBe(0);
  });

  it("connects a lazy client that never connected and waits for ready", async () => {
    const redis = fake("wait");
    redis.connect.mockImplementation(async () => {
      redis.status = "connecting";
      await new Promise((r) => setTimeout(r, 5));
      redis.stream = { writable: true };
      redis.status = "ready";
      redis.emit("ready");
    });
    await waitForRedisReady(redis as unknown as IORedis, opts);
    expect(redis.connect).toHaveBeenCalledTimes(1);
    expect(redis.listenerCount("ready")).toBe(0);
    expect(redis.listenerCount("end")).toBe(0);
  });

  it("a 'ready' client whose socket died waits for the reconnect, without a competing connect", async () => {
    const redis = fake("ready", { writable: false });
    let done = false;
    const wait = waitForRedisReady(redis as unknown as IORedis, opts).then(() => { done = true; });
    await Promise.resolve();
    expect(done).toBe(false);
    redis.status = "reconnecting";
    redis.stream = { writable: true };
    redis.status = "ready";
    redis.emit("ready");
    await wait;
    expect(redis.connect).not.toHaveBeenCalled();
  });

  it("rejects after timeoutMs with the label and leaves no listeners", async () => {
    vi.useFakeTimers();
    const redis = fake("connecting");
    const result = expect(waitForRedisReady(redis as unknown as IORedis, opts)).rejects.toThrow("Test Redis readiness timed out");
    await vi.advanceTimersByTimeAsync(1000);
    await result;
    expect(redis.listenerCount("ready")).toBe(0);
    expect(redis.listenerCount("end")).toBe(0);
  });

  it("rejects when the connection ends while waiting", async () => {
    const redis = fake("reconnecting");
    const result = waitForRedisReady(redis as unknown as IORedis, opts);
    redis.emit("end");
    await expect(result).rejects.toThrow("Test Redis connection ended before readiness");
  });
});
