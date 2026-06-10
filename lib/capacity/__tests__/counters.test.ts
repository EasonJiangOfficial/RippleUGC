/**
 * Tests for the generic self-metering Redis counters.
 *
 * Covers: UTC bucket key shape, happy-path incr/read, and the fail-open
 * contract (a Redis throw must NOT break the hot path — incr is a no-op,
 * readUsage returns 0, readUsageStrict re-throws so collectors can degrade).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { redisMock } = vi.hoisted(() => ({
  redisMock: {
    incrby: vi.fn(),
    expire: vi.fn(),
    get: vi.fn(),
  },
}));

vi.mock("@/lib/redis-pubsub", () => ({
  getPublisher: () => redisMock,
}));

import {
  bucket,
  usageKey,
  incrUsage,
  readUsage,
  readUsageStrict,
} from "../counters";

beforeEach(() => {
  redisMock.incrby.mockReset().mockResolvedValue(1);
  redisMock.expire.mockReset().mockResolvedValue(1);
  redisMock.get.mockReset().mockResolvedValue(null);
});

describe("bucket / usageKey — UTC time buckets", () => {
  const now = new Date("2026-06-08T14:32:10.000Z");

  it("month bucket is YYYY-MM", () => {
    expect(bucket("month", now)).toBe("2026-06");
  });

  it("day bucket is YYYY-MM-DD", () => {
    expect(bucket("day", now)).toBe("2026-06-08");
  });

  it("usageKey embeds id + bucket", () => {
    expect(usageKey("rapidapi:tiktok-api23", "month", now)).toBe(
      "usage:rapidapi:tiktok-api23:2026-06",
    );
    expect(usageKey("post-for-me", "day", now)).toBe(
      "usage:post-for-me:2026-06-08",
    );
  });
});

describe("incrUsage — happy path", () => {
  it("INCRBY + EXPIRE on the right key", async () => {
    await incrUsage("post-for-me", 1, "month");
    expect(redisMock.incrby).toHaveBeenCalledWith(
      expect.stringMatching(/^usage:post-for-me:\d{4}-\d{2}$/),
      1,
    );
    expect(redisMock.expire).toHaveBeenCalledTimes(1);
  });

  it("rounds a fractional delta and counts tokens", async () => {
    await incrUsage("openai:embeddings", 1234.7, "month");
    expect(redisMock.incrby).toHaveBeenCalledWith(expect.any(String), 1235);
  });

  it("day bucket increments the YYYY-MM-DD key with the 48 h TTL", async () => {
    // The per-day counter is what the looter2 daily budget gate reads
    // (lib/scrape/looter2-budget.ts) — the key must self-expire so stale
    // buckets clean up without ops attention.
    await incrUsage("rapidapi:instagram-looter2", 1, "day");
    expect(redisMock.incrby).toHaveBeenCalledWith(
      expect.stringMatching(
        /^usage:rapidapi:instagram-looter2:\d{4}-\d{2}-\d{2}$/,
      ),
      1,
    );
    expect(redisMock.expire).toHaveBeenCalledWith(
      expect.any(String),
      48 * 60 * 60,
    );
  });

  it("by <= 0 is a no-op (no negative/zero writes)", async () => {
    await incrUsage("x", 0);
    await incrUsage("x", -5);
    expect(redisMock.incrby).not.toHaveBeenCalled();
  });
});

describe("incrUsage — fail-open", () => {
  it("a Redis throw is swallowed (never breaks the hot path)", async () => {
    redisMock.incrby.mockRejectedValueOnce(new Error("redis down"));
    await expect(incrUsage("x", 1)).resolves.toBeUndefined();
  });
});

describe("readUsage — fail-open returns 0", () => {
  it("returns the stored count on success", async () => {
    redisMock.get.mockResolvedValueOnce("42");
    expect(await readUsage("x", "month")).toBe(42);
  });

  it("missing key → 0", async () => {
    redisMock.get.mockResolvedValueOnce(null);
    expect(await readUsage("x", "month")).toBe(0);
  });

  it("Redis throw → 0 (fail-open, ambiguous by design)", async () => {
    redisMock.get.mockRejectedValueOnce(new Error("redis down"));
    expect(await readUsage("x", "month")).toBe(0);
  });

  it("garbage value → 0", async () => {
    redisMock.get.mockResolvedValueOnce("not-a-number");
    expect(await readUsage("x", "month")).toBe(0);
  });
});

describe("readUsageStrict — throws so collectors can degrade", () => {
  it("returns the count on success", async () => {
    redisMock.get.mockResolvedValueOnce("7");
    expect(await readUsageStrict("x", "month")).toBe(7);
  });

  it("re-throws on Redis failure (distinguishes 0 calls from down)", async () => {
    redisMock.get.mockRejectedValueOnce(new Error("redis down"));
    await expect(readUsageStrict("x", "month")).rejects.toThrow("redis down");
  });
});
