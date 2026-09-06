/**
 * The admin fan-out ceiling, driven through the REAL `checkRateLimit` with a
 * dead Redis.
 *
 * The bug was never "the limiter is wrong" — it was that `checkRateLimit` fails
 * OPEN unless a caller opts out, and five of the six fan-out routes did not.
 * A source guard says the flag is present; this says what the flag DOES, which
 * is the only thing the metered vendor bill cares about. `ioredis` is mocked so
 * `eval` throws — a Redis blip, exactly the condition under which the ceiling
 * used to disappear.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const evalMock = vi.hoisted(() => vi.fn());

vi.mock("ioredis", () => ({
  default: class {
    on() {
      return this;
    }
    eval(...args: unknown[]) {
      return evalMock(...args);
    }
  },
}));

import { adminFanOutRateLimit } from "@/lib/admin/fanout-rate-limit";

beforeEach(() => {
  vi.clearAllMocks();
  // allowed = 1, countAfter = 1, oldest = ""
  evalMock.mockResolvedValue([1, 1, ""]);
});

describe("adminFanOutRateLimit", () => {
  it("admits a call when Redis is healthy and under the ceiling", async () => {
    expect(await adminFanOutRateLimit("discover-formats", "admin-1")).toBeNull();
  });

  it("429s when Redis is DEAD — the ceiling is fail-closed", async () => {
    evalMock.mockRejectedValue(new Error("ECONNREFUSED"));

    const res = await adminFanOutRateLimit("discover-formats", "admin-1");

    expect(res).not.toBeNull();
    expect(res!.status).toBe(429);
    expect((await res!.json()).error).toMatch(/Too many requests/);
  });

  it("429s when the ceiling is genuinely spent", async () => {
    evalMock.mockResolvedValue([0, 1, String(Date.now())]);

    const res = await adminFanOutRateLimit("bulk-enrich-creators", "admin-1");

    expect(res!.status).toBe(429);
  });

  it("keys per admin, under the key shape these routes already used", async () => {
    await adminFanOutRateLimit("sync-popular-creators", "admin-7");

    const key = evalMock.mock.calls[0][2] as string;
    expect(key).toContain("rl:admin-sync-popular-creators:admin-7");
  });

  it("carries the per-route ceiling through (sync-group-inspiration allows 3)", async () => {
    await adminFanOutRateLimit("sync-group-inspiration", "admin-1", 3);
    expect(evalMock.mock.calls[0][5]).toBe("3");

    evalMock.mockClear();
    await adminFanOutRateLimit("discover-formats", "admin-1");
    expect(evalMock.mock.calls[0][5]).toBe("1");
  });
});
