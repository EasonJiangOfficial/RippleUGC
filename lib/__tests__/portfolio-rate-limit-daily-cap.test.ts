/**
 * Unit tests for lib/portfolio/rate-limit.ts — the daily generation cap and
 * the trial-reminder send-once guard.
 *
 * These pin the hardening fixes:
 *   1. The daily cap is IDEMPOTENT on reservationId — a retry of the same
 *      generation does NOT consume a second slot (closes the per-retry
 *      double-count).
 *   2. A reserved slot can be RELEASED — a cache hit / early failure gives the
 *      slot back instead of leaking daily-cap capacity for the rest of the UTC
 *      day.
 *   3. claimTrialReminder returns true exactly ONCE per (portfolioId,
 *      trialEndsAt) window — every later hourly tick collapses onto the same
 *      key and returns false (closes the every-hour reminder spam).
 *
 * Deterministic + no live Redis: a tiny in-memory fake ioredis runs the Lua
 * reservation logic + SET NX / ZREM semantics in JS. `@/lib/rate-limit` is
 * mocked so the no-reservationId fallback path is also covered.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

// ─── In-memory fake ioredis ──────────────────────────────────────────────────
//
// Captures sorted-set membership + plain string keys so we can drive the
// reservation/release/claim semantics through the module's real code paths.

interface ZSet {
  // member → score
  [member: string]: number;
}

class FakeRedis {
  // key → sorted set (member→score)
  private zsets = new Map<string, ZSet>();
  // key → string value (for SET NX)
  private strings = new Map<string, string>();
  /** When true, every operation throws — simulates a Redis outage. */
  public throwOnOp = false;

  on(): this {
    return this;
  }

  // Minimal Lua interpreter for the RESERVE_LUA script the module uses. We
  // don't run real Lua — we replicate its exact decision logic so the test
  // exercises the SAME branching the module relies on.
  async eval(
    _script: string,
    _numKeys: number,
    key: string,
    member: string,
    maxRequests: string,
    ttl: string,
    score: string,
  ): Promise<number> {
    if (this.throwOnOp) throw new Error("redis down");
    void ttl;
    const set = this.zsets.get(key) ?? {};
    // Member already present → already reserved → 1 without re-counting.
    if (Object.prototype.hasOwnProperty.call(set, member)) {
      return 1;
    }
    const count = Object.keys(set).length;
    if (count >= Number(maxRequests)) {
      return 0;
    }
    set[member] = Number(score);
    this.zsets.set(key, set);
    return 1;
  }

  async zrem(key: string, member: string): Promise<number> {
    if (this.throwOnOp) throw new Error("redis down");
    const set = this.zsets.get(key);
    if (!set || !Object.prototype.hasOwnProperty.call(set, member)) return 0;
    delete set[member];
    return 1;
  }

  // SET key val PX ms NX → "OK" on first claim, null thereafter.
  async set(
    key: string,
    value: string,
    _pxFlag: string,
    _ms: string | number,
    _nxFlag: string,
  ): Promise<"OK" | null> {
    if (this.throwOnOp) throw new Error("redis down");
    if (this.strings.has(key)) return null;
    this.strings.set(key, value);
    return "OK";
  }

  /** Test helper — current member count of a zset key. */
  cardinality(key: string): number {
    return Object.keys(this.zsets.get(key) ?? {}).length;
  }
}

let fake: FakeRedis;

// One shared fake instance per test so module-level `capRedis` caching is fine.
vi.mock("ioredis", () => {
  return {
    default: class {
      constructor() {
        return fake as unknown as object;
      }
    },
  };
});

// Mock the shared limiter so the no-reservationId fallback is deterministic.
const checkRateLimitMock = vi.fn();
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimitMock(...args),
}));

async function freshModule() {
  vi.resetModules();
  fake = new FakeRedis();
  return import("@/lib/portfolio/rate-limit");
}

beforeEach(() => {
  checkRateLimitMock.mockReset();
  vi.restoreAllMocks();
  // Silence the module's console.error on the fail paths.
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("reserveDailyGenerationSlot — idempotency + cap", () => {
  it("re-reserving with the SAME reservationId does not consume a second slot", async () => {
    const mod = await freshModule();
    // cap of 2.
    const a = await mod.reserveDailyGenerationSlot(2, "job-A");
    const aRetry = await mod.reserveDailyGenerationSlot(2, "job-A"); // BullMQ retry
    expect(a).toBe(true);
    expect(aRetry).toBe(true);

    const day = new Date().toISOString().slice(0, 10);
    // Only ONE member counted for job-A despite two reservations.
    expect(fake.cardinality(`rl:pf:genday:${day}`)).toBe(1);
  });

  it("distinct reservationIds each consume a slot and the cap blocks the overflow", async () => {
    const mod = await freshModule();
    const a = await mod.reserveDailyGenerationSlot(2, "job-A");
    const b = await mod.reserveDailyGenerationSlot(2, "job-B");
    const c = await mod.reserveDailyGenerationSlot(2, "job-C"); // over cap
    expect(a).toBe(true);
    expect(b).toBe(true);
    expect(c).toBe(false);
  });

  it("a retry of an already-reserved job is admitted even when the cap is full", async () => {
    const mod = await freshModule();
    // Fill the cap with one slot.
    expect(await mod.reserveDailyGenerationSlot(1, "job-A")).toBe(true);
    // A different job is blocked…
    expect(await mod.reserveDailyGenerationSlot(1, "job-B")).toBe(false);
    // …but job-A's own retry still passes (it already holds its slot).
    expect(await mod.reserveDailyGenerationSlot(1, "job-A")).toBe(true);
  });

  it("releaseDailyGenerationSlot frees the slot for a new generation (no leak)", async () => {
    const mod = await freshModule();
    const day = new Date().toISOString().slice(0, 10);

    expect(await mod.reserveDailyGenerationSlot(1, "job-A")).toBe(true);
    // Cap is full — a second job can't reserve.
    expect(await mod.reserveDailyGenerationSlot(1, "job-B")).toBe(false);

    // job-A was a cache hit / early failure → release its slot.
    await mod.releaseDailyGenerationSlot("job-A");
    expect(fake.cardinality(`rl:pf:genday:${day}`)).toBe(0);

    // Now job-B can reserve — the slot did not leak.
    expect(await mod.reserveDailyGenerationSlot(1, "job-B")).toBe(true);
  });

  it("cap <= 0 / non-finite means no cap (always allowed)", async () => {
    const mod = await freshModule();
    expect(await mod.reserveDailyGenerationSlot(0, "job-A")).toBe(true);
    expect(await mod.reserveDailyGenerationSlot(-5, "job-A")).toBe(true);
    expect(await mod.reserveDailyGenerationSlot(NaN, "job-A")).toBe(true);
  });

  it("falls back to the shared limiter when no reservationId is given", async () => {
    const mod = await freshModule();
    checkRateLimitMock.mockResolvedValue({
      allowed: false,
      remaining: 0,
      retryAfterSec: 10,
    });
    const res = await mod.reserveDailyGenerationSlot(5);
    expect(res).toBe(false);
    expect(checkRateLimitMock).toHaveBeenCalledTimes(1);
  });

  it("fails OPEN on a Redis error (operational guardrail, not a security gate)", async () => {
    const mod = await freshModule();
    fake.throwOnOp = true;
    const res = await mod.reserveDailyGenerationSlot(1, "job-A");
    expect(res).toBe(true);
  });

  it("release swallows Redis errors (never throws)", async () => {
    const mod = await freshModule();
    fake.throwOnOp = true;
    await expect(
      mod.releaseDailyGenerationSlot("job-A"),
    ).resolves.toBeUndefined();
  });
});

describe("claimTrialReminder — send exactly once per trial window", () => {
  it("returns true the first time and false on every later tick", async () => {
    const mod = await freshModule();
    const end = new Date("2026-06-10T00:00:00.000Z");
    const first = await mod.claimTrialReminder("pf-1", end);
    const second = await mod.claimTrialReminder("pf-1", end); // next hourly tick
    const third = await mod.claimTrialReminder("pf-1", end);
    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(third).toBe(false);
  });

  it("a different portfolio claims independently", async () => {
    const mod = await freshModule();
    const end = new Date("2026-06-10T00:00:00.000Z");
    expect(await mod.claimTrialReminder("pf-1", end)).toBe(true);
    expect(await mod.claimTrialReminder("pf-2", end)).toBe(true);
  });

  it("a NEW trial window (different trialEndsAt) can claim a fresh reminder", async () => {
    const mod = await freshModule();
    const end1 = new Date("2026-06-10T00:00:00.000Z");
    const end2 = new Date("2026-06-20T00:00:00.000Z");
    expect(await mod.claimTrialReminder("pf-1", end1)).toBe(true);
    expect(await mod.claimTrialReminder("pf-1", end1)).toBe(false);
    // Trial extended / re-issued with a new end → new key → fresh claim.
    expect(await mod.claimTrialReminder("pf-1", end2)).toBe(true);
  });

  it("fails CLOSED on a Redis error (does NOT send)", async () => {
    const mod = await freshModule();
    fake.throwOnOp = true;
    const end = new Date("2026-06-10T00:00:00.000Z");
    expect(await mod.claimTrialReminder("pf-1", end)).toBe(false);
  });
});
