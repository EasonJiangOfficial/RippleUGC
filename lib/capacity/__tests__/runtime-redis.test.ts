import { EventEmitter } from "node:events";
import type IORedis from "ioredis";
import { afterEach, describe, expect, it, vi } from "vitest";
const duplicate = vi.hoisted(() => vi.fn());
vi.mock("@/lib/redis-pubsub", () => ({ getPublisher: () => ({ duplicate }) }));
import { getCapacityRedis, waitForCapacityRedisReady } from "../runtime-redis";
function connection(status = "connecting") {
  return Object.assign(new EventEmitter(), { status, connect: vi.fn(async () => {} ) });
}
afterEach(() => vi.useRealTimers());
describe("bounded telemetry connection readiness", () => {
  it("keeps stale-command queueing disabled on its dedicated client", () => {
    const redis = connection(); duplicate.mockReturnValue(redis);
    expect(getCapacityRedis()).toBe(redis);
    expect(duplicate).toHaveBeenCalledWith(expect.objectContaining({ enableOfflineQueue: false, commandTimeout: 2500, maxRetriesPerRequest: 1 }));
  });
  it("awaits an eager first connect and cleans up readiness listeners", async () => {
    const redis = connection(); let complete = false;
    const ready = waitForCapacityRedisReady(redis as unknown as IORedis).then(() => { complete = true; });
    await Promise.resolve(); expect(complete).toBe(false);
    redis.status = "ready"; redis.emit("ready"); await ready;
    expect(complete).toBe(true); expect(redis.listenerCount("ready")).toBe(0); expect(redis.listenerCount("end")).toBe(0);
    expect(redis.connect).not.toHaveBeenCalled();
  });
  it("waits for reconnect without starting a competing connect", async () => {
    const redis = connection("reconnecting");
    const ready = waitForCapacityRedisReady(redis as unknown as IORedis);
    redis.status = "ready"; redis.emit("ready"); await ready;
    expect(redis.connect).not.toHaveBeenCalled();
  });
  it("times out within 2500ms without leaving listeners or commands behind", async () => {
    vi.useFakeTimers(); const redis = connection();
    const result = expect(waitForCapacityRedisReady(redis as unknown as IORedis)).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(2500); await result;
    expect(redis.listenerCount("ready")).toBe(0); expect(redis.listenerCount("end")).toBe(0);
    expect(redis.connect).not.toHaveBeenCalled();
  });
  it("can reconnect an ended connection on a later tick", async () => {
    const redis = connection("end");
    redis.connect.mockImplementation(async () => { redis.status = "ready"; redis.emit("ready"); });
    await waitForCapacityRedisReady(redis as unknown as IORedis);
    expect(redis.connect).toHaveBeenCalledTimes(1);
  });
  it("a terminal connection failure is bounded and leaves no listeners", async () => {
    const redis = connection("wait"); redis.connect.mockRejectedValue(new Error("unavailable"));
    await expect(waitForCapacityRedisReady(redis as unknown as IORedis)).rejects.toThrow("connection failed");
    expect(redis.listenerCount("ready")).toBe(0); expect(redis.listenerCount("end")).toBe(0);
  });
});
