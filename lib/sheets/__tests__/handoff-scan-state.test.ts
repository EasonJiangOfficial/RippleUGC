import { beforeEach, describe, expect, it, vi } from "vitest";
const redis = vi.hoisted(() => ({ get: vi.fn(), eval: vi.fn() }));
const ready = vi.hoisted(() => vi.fn());
vi.mock("@/lib/capacity/runtime-redis", () => ({ getCapacityRedis: () => redis, waitForCapacityRedisReady: ready }));
import { loadHandoffScan } from "../handoff-scan-state";
beforeEach(() => { vi.clearAllMocks(); ready.mockResolvedValue(undefined); redis.get.mockResolvedValue(null); redis.eval.mockResolvedValue(1); });
describe("persistent Sheet scan receipt", () => {
  it("waits for bounded Redis readiness and hashes Sheet identity", async () => {
    const scan = await loadHandoffScan("private-sheet", "private-tab");
    expect(ready.mock.invocationCallOrder[0]).toBeLessThan(redis.get.mock.invocationCallOrder[0]);
    expect(redis.get.mock.calls[0][0]).not.toContain("private");
    expect(scan.state).toEqual({ afterId: null, rejected: false });
    expect(await scan.commit({ afterId: "last-post", rejected: true })).toBe(true);
    expect(redis.eval.mock.calls[0][3]).toBe("missing");
  });
  it("preserves restart progress and refuses a stale CAS", async () => {
    const raw = JSON.stringify({ afterId: "p500", rejected: true, revision: "prior" });
    redis.get.mockResolvedValue(raw); redis.eval.mockResolvedValue(0);
    const scan = await loadHandoffScan("s", "t");
    expect(scan.state).toMatchObject({ afterId: "p500", rejected: true });
    expect(await scan.commit({ afterId: null, rejected: false })).toBe(false);
    expect(redis.eval.mock.calls[0]).toContain(raw);
  });
  it("never silently resets corrupt state or an unavailable Redis", async () => {
    redis.get.mockResolvedValue('{"afterId":42,"rejected":false}');
    await expect(loadHandoffScan("s", "t")).rejects.toThrow("Invalid");
    ready.mockRejectedValue(new Error("unavailable"));
    await expect(loadHandoffScan("s", "t")).rejects.toThrow("unavailable");
    expect(redis.eval).not.toHaveBeenCalled();
  });
});
