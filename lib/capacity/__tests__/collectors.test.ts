/**
 * Tests for the usage collectors — authoritative reads, the Resend SENT filter,
 * RapidAPI header-snapshot vs counter fallback, the INFO parser, and the
 * graceful-degradation contract: an unreadable metric → null/estimated, NEVER a
 * false 0/ok. Also verifies Promise.allSettled isolation in collectAll.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { prismaMock, redisMock } = vi.hoisted(() => ({
  prismaMock: {
    $queryRaw: vi.fn(),
    video: { aggregate: vi.fn() },
    emailOutbox: { count: vi.fn() },
  },
  redisMock: {
    info: vi.fn(),
    get: vi.fn(),
    zrange: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/redis-pubsub", () => ({ getPublisher: () => redisMock }));

import {
  collectSupabaseDb,
  collectS3Storage,
  collectResend,
  collectRedisMemory,
  collectRedisMaxmemory,
  collectGroqAsr,
  collectRapidApi,
  collectAll,
  parseInfoNumber,
  billingPeriodStartUtc,
  resendBillingCycleDay,
} from "../collectors";

beforeEach(() => {
  prismaMock.$queryRaw.mockReset();
  prismaMock.video.aggregate.mockReset();
  prismaMock.emailOutbox.count.mockReset();
  redisMock.info.mockReset();
  redisMock.get.mockReset();
  redisMock.zrange.mockReset();
});

describe("collectSupabaseDb — pg_database_size", () => {
  it("returns DB size as a number from the bigint row", async () => {
    prismaMock.$queryRaw.mockResolvedValueOnce([{ size: BigInt(123456789) }]);
    const m = await collectSupabaseDb();
    expect(m).toEqual({ id: "supabase:db", used: 123456789, estimated: false });
  });

  it("a throwing query degrades to null (never a false 0)", async () => {
    prismaMock.$queryRaw.mockRejectedValueOnce(new Error("db down"));
    const m = await collectSupabaseDb();
    expect(m.used).toBeNull();
    expect(m.estimated).toBe(true);
  });
});

describe("collectS3Storage — SUM(Video.sizeBytes)", () => {
  it("reads sizeBytes sum", async () => {
    prismaMock.video.aggregate.mockResolvedValueOnce({
      _sum: { sizeBytes: BigInt("9000000000") },
    });
    const m = await collectS3Storage();
    expect(m.used).toBe(9_000_000_000);
    expect(m.estimated).toBe(true);
  });

  it("null sum means no tracked Video bytes, not an empty S3 bucket", async () => {
    prismaMock.video.aggregate.mockResolvedValueOnce({ _sum: { sizeBytes: null } });
    const m = await collectS3Storage();
    expect(m.used).toBe(0);
    expect(m.estimated).toBe(true);
  });

  it("a DB error degrades to null", async () => {
    prismaMock.video.aggregate.mockRejectedValueOnce(new Error("db down"));
    expect((await collectS3Storage()).used).toBeNull();
  });
});

describe("collectResend — EmailOutbox SENT this BILLING PERIOD", () => {
  afterEach(() => {
    delete process.env.RESEND_BILLING_CYCLE_DAY;
  });

  it("counts from the 15th of THIS month once the 15th has passed — NOT the 1st", async () => {
    // The bug: a calendar-month window counted sends the provider's meter had
    // already reset and forgotten. Measured on production 2026-07-26 the
    // calendar count was 3,712 vs 1,763 for the billing window, against a
    // dashboard figure of 1,618 — a 2.1x overcount that pushed a healthy
    // account "over quota".
    prismaMock.emailOutbox.count.mockResolvedValueOnce(42);
    const now = new Date("2026-06-26T07:00:00Z");
    const m = await collectResend(now);
    expect(m.used).toBe(42);
    const where = prismaMock.emailOutbox.count.mock.calls[0][0].where;
    expect(where.status).toBe("SENT");
    expect(where.provider).toBe("resend");
    expect(where.sentAt.gte).toEqual(new Date(Date.UTC(2026, 5, 15)));
    // Explicitly NOT the calendar-month start.
    expect(where.sentAt.gte).not.toEqual(new Date(Date.UTC(2026, 5, 1)));
  });

  it("before the 15th, the window starts on LAST month's 15th", async () => {
    prismaMock.emailOutbox.count.mockResolvedValueOnce(7);
    await collectResend(new Date("2026-06-08T07:00:00Z"));
    const where = prismaMock.emailOutbox.count.mock.calls[0][0].where;
    expect(where.sentAt.gte).toEqual(new Date(Date.UTC(2026, 4, 15)));
  });

  it("rolls over the year boundary (Jan 8 → Dec 15 of the previous year)", async () => {
    prismaMock.emailOutbox.count.mockResolvedValueOnce(1);
    await collectResend(new Date("2026-01-08T00:00:00Z"));
    const where = prismaMock.emailOutbox.count.mock.calls[0][0].where;
    expect(where.sentAt.gte).toEqual(new Date(Date.UTC(2025, 11, 15)));
  });

  it("exactly ON the cycle day counts from that day (inclusive), not last month", async () => {
    prismaMock.emailOutbox.count.mockResolvedValueOnce(1);
    await collectResend(new Date("2026-06-15T00:00:00Z"));
    const where = prismaMock.emailOutbox.count.mock.calls[0][0].where;
    expect(where.sentAt.gte).toEqual(new Date(Date.UTC(2026, 5, 15)));
  });

  it("RESEND_BILLING_CYCLE_DAY overrides the renewal day", async () => {
    process.env.RESEND_BILLING_CYCLE_DAY = "3";
    prismaMock.emailOutbox.count.mockResolvedValueOnce(1);
    await collectResend(new Date("2026-06-08T07:00:00Z"));
    const where = prismaMock.emailOutbox.count.mock.calls[0][0].where;
    expect(where.sentAt.gte).toEqual(new Date(Date.UTC(2026, 5, 3)));
  });

  it("a malformed / out-of-range cycle day falls back to 15 (never throws)", () => {
    for (const bad of ["abc", "0", "29", "31", "-4", "2.5"]) {
      process.env.RESEND_BILLING_CYCLE_DAY = bad;
      expect(resendBillingCycleDay(), bad).toBe(15);
    }
  });

  it("billingPeriodStartUtc is pure UTC month math", () => {
    expect(billingPeriodStartUtc(new Date("2026-03-01T00:00:00Z"), 15)).toEqual(
      new Date(Date.UTC(2026, 1, 15)),
    );
    expect(billingPeriodStartUtc(new Date("2026-03-31T23:59:59Z"), 15)).toEqual(
      new Date(Date.UTC(2026, 2, 15)),
    );
  });

  it("a DB error degrades to null", async () => {
    prismaMock.emailOutbox.count.mockRejectedValueOnce(new Error("db down"));
    expect((await collectResend()).used).toBeNull();
  });
});

describe("parseInfoNumber — Redis INFO parsing", () => {
  const info = "# Memory\r\nused_memory:1048576\r\nmaxmemory:0\r\nmaxmemory_policy:noeviction\r\n";

  it("parses a field at line start", () => {
    expect(parseInfoNumber(info, "used_memory")).toBe(1048576);
  });

  it("does not confuse maxmemory with maxmemory_policy", () => {
    expect(parseInfoNumber(info, "maxmemory")).toBe(0);
  });

  it("absent field → null", () => {
    expect(parseInfoNumber(info, "nonexistent")).toBeNull();
  });
});

describe("collectRedisMemory / Maxmemory", () => {
  it("reads used_memory from INFO", async () => {
    redisMock.info.mockResolvedValueOnce("used_memory:2048\r\nmaxmemory:4096\r\n");
    expect((await collectRedisMemory()).used).toBe(2048);
  });

  it("INFO throw → used null (degrade)", async () => {
    redisMock.info.mockRejectedValueOnce(new Error("redis down"));
    expect((await collectRedisMemory()).used).toBeNull();
  });

  it("maxmemory side-channel returns the cap, null on failure", async () => {
    redisMock.info.mockResolvedValueOnce("maxmemory:4096\r\n");
    expect(await collectRedisMaxmemory()).toBe(4096);
    redisMock.info.mockRejectedValueOnce(new Error("redis down"));
    expect(await collectRedisMaxmemory()).toBeNull();
  });
});

describe("collectGroqAsr — asr ZSET today", () => {
  it("sums WITHSCORES minutes", async () => {
    redisMock.zrange.mockResolvedValueOnce(["a", "10", "b", "20.5"]);
    const m = await collectGroqAsr(new Date("2026-06-08T07:00:00Z"));
    expect(m.used).toBeCloseTo(30.5, 5);
  });

  it("Redis throw → null (degrade)", async () => {
    redisMock.zrange.mockRejectedValueOnce(new Error("redis down"));
    expect((await collectGroqAsr()).used).toBeNull();
  });
});

describe("collectRapidApi — header snapshot vs counter", () => {
  // collectRapidApi reads the COUNTER first (readUsageStrict → redis.get on the
  // usage key), then the HEADER snapshot (redis.get on the header key). So the
  // first mocked get() is the counter and the second is the header.
  const NOW = new Date("2026-06-08T07:00:00Z");

  it("uses a CURRENT-MONTH header snapshot (authoritative, not estimated)", async () => {
    redisMock.get
      .mockResolvedValueOnce("0") // counter = 0
      .mockResolvedValueOnce(
        JSON.stringify({
          remaining: 200,
          limit: 1000,
          capturedAt: "2026-06-08T06:00:00Z", // same UTC month as NOW
        }),
      );
    const m = await collectRapidApi("rapidapi:tiktok-api23", "host", NOW);
    expect(m.used).toBe(800); // limit - remaining
    expect(m.estimated).toBe(false);
  });

  it("reports max(header, counter) — a partial header can't undercount the counter", async () => {
    // Counter (full per-request tally) is HIGHER than the per-endpoint header.
    redisMock.get
      .mockResolvedValueOnce("950") // counter = 950
      .mockResolvedValueOnce(
        JSON.stringify({
          remaining: 200,
          limit: 1000, // header-derived used = 800 < 950
          capturedAt: "2026-06-08T06:00:00Z",
        }),
      );
    const m = await collectRapidApi("rapidapi:instagram-looter2", "host", NOW);
    expect(m.used).toBe(950); // max(800, 950) — counter wins, no undercount
    expect(m.estimated).toBe(false);
  });

  it("STALE (prior-month) header is ignored → falls back to the counter (no suppressed warning)", async () => {
    redisMock.get
      .mockResolvedValueOnce("700") // counter for THIS month
      .mockResolvedValueOnce(
        JSON.stringify({
          remaining: 990,
          limit: 1000, // header used = 10 (looks safe) but it's last month's
          capturedAt: "2026-05-31T23:00:00Z", // PRIOR UTC month
        }),
      );
    const m = await collectRapidApi("rapidapi:instagram-looter2", "host", NOW);
    // Stale header must NOT suppress the real counter — report the counter.
    expect(m.used).toBe(700);
    expect(m.estimated).toBe(true);
  });

  it("header with missing/invalid capturedAt is treated as stale → counter", async () => {
    redisMock.get
      .mockResolvedValueOnce("500") // counter
      .mockResolvedValueOnce(
        JSON.stringify({ remaining: 999, limit: 1000, capturedAt: "x" }),
      );
    const m = await collectRapidApi("rapidapi:tiktok-api23", "host", NOW);
    expect(m.used).toBe(500); // invalid capturedAt → fall back to counter
    expect(m.estimated).toBe(true);
  });

  it("falls back to the monthly counter when no header (estimated)", async () => {
    // First get() = counter, second = header lookup (null).
    redisMock.get.mockResolvedValueOnce("345").mockResolvedValueOnce(null);
    const m = await collectRapidApi("rapidapi:tiktok-api23", "host", NOW);
    expect(m.used).toBe(345);
    expect(m.estimated).toBe(true);
  });

  it("Redis throw → null (degrade, never false 0)", async () => {
    redisMock.get.mockRejectedValueOnce(new Error("redis down"));
    const m = await collectRapidApi("rapidapi:tiktok-api23", "host", NOW);
    expect(m.used).toBeNull();
    expect(m.estimated).toBe(true);
  });
});

describe("collectAll — Promise.allSettled isolation", () => {
  it("one failing collector does not blank the rest", async () => {
    // DB query throws (supabase) but storage + resend succeed.
    prismaMock.$queryRaw.mockRejectedValue(new Error("db down"));
    prismaMock.video.aggregate.mockResolvedValue({ _sum: { sizeBytes: BigInt(100) } });
    prismaMock.emailOutbox.count.mockResolvedValue(5);
    redisMock.info.mockResolvedValue("used_memory:1024\r\nmaxmemory:0\r\n");
    redisMock.zrange.mockResolvedValue([]);
    redisMock.get.mockResolvedValue(null);

    const { metrics } = await collectAll({ now: new Date("2026-06-08T07:00:00Z") });
    const byId = new Map(metrics.map((m) => [m.id, m]));
    expect(byId.get("supabase:db")!.used).toBeNull(); // degraded
    expect(byId.get("s3:storage")!.used).toBe(100); // unaffected
    expect(byId.get("resend")!.used).toBe(5); // unaffected
    expect(metrics.length).toBe(9);
  });
});
