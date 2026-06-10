/**
 * Tests for lib/inspiration/asr-budget.ts — the daily ASR minutes guard.
 *
 * Pins the Groq-consolidation back-compat contract:
 *   - the Redis key is UNCHANGED (`inspiration:asr:minutes:<UTC day>`), so
 *     existing counters / the capacity watcher keep working across the
 *     Deepgram → Groq swap;
 *   - `ASR_DAILY_MINUTES_LIMIT` is preferred, the legacy
 *     `DEEPGRAM_DAILY_MINUTES_LIMIT` name still works, default is 500.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const redisMock = vi.hoisted(() => ({
  zadd: vi.fn(),
  expire: vi.fn(),
  zrange: vi.fn(),
  zrem: vi.fn(),
}));
const getPublisherMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/redis-pubsub", () => ({ getPublisher: getPublisherMock }));

import {
  asrBudgetKey,
  reserveDailyAsrBudget,
} from "@/lib/inspiration/asr-budget";

const ENV_KEYS = ["ASR_DAILY_MINUTES_LIMIT", "DEEPGRAM_DAILY_MINUTES_LIMIT"];
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  getPublisherMock.mockReturnValue(redisMock);
  redisMock.zadd.mockResolvedValue(1);
  redisMock.expire.mockResolvedValue(1);
  redisMock.zrem.mockResolvedValue(1);
  // Default: the set contains exactly this call's reservation (2 minutes).
  redisMock.zrange.mockResolvedValue(["member-1", "2"]);
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("asrBudgetKey", () => {
  it("is the UNCHANGED per-UTC-day key (back-compat across the Groq swap)", () => {
    expect(asrBudgetKey(new Date("2026-06-10T12:00:00Z"))).toBe(
      "inspiration:asr:minutes:2026-06-10",
    );
  });
});

describe("reserveDailyAsrBudget — env resolution", () => {
  it("an INVALID primary falls through to the legacy env, not the default (Bugbot)", async () => {
    // capacity/limits resolves primary→legacy→default; the budget must agree
    // or enforcement and alerts disagree on the day's cap.
    process.env.ASR_DAILY_MINUTES_LIMIT = "not-a-number";
    process.env.DEEPGRAM_DAILY_MINUTES_LIMIT = "1";
    // 1-minute cap + a 120s reservation → over budget (proves the legacy
    // value, not the 500 default, is in force).
    const r = await reserveDailyAsrBudget(120);
    expect(r.allowed).toBe(false);
  });

  it("invalid primary AND legacy → the built-in default applies", async () => {
    process.env.ASR_DAILY_MINUTES_LIMIT = "nope";
    process.env.DEEPGRAM_DAILY_MINUTES_LIMIT = "-5";
    // 120s ≪ 500-minute default → allowed.
    const r = await reserveDailyAsrBudget(120);
    expect(r.allowed).toBe(true);
  });

  it("prefers ASR_DAILY_MINUTES_LIMIT over the legacy name", async () => {
    process.env.ASR_DAILY_MINUTES_LIMIT = "1";
    process.env.DEEPGRAM_DAILY_MINUTES_LIMIT = "1000";
    // 120s = 2 minutes > 1-minute cap → blocked (proves the new env won).
    const r = await reserveDailyAsrBudget(120);
    expect(r.allowed).toBe(false);
    // The over-budget reservation was rolled back.
    expect(redisMock.zrem).toHaveBeenCalledTimes(1);
  });

  it("still honors the legacy DEEPGRAM_DAILY_MINUTES_LIMIT when the new env is unset", async () => {
    process.env.DEEPGRAM_DAILY_MINUTES_LIMIT = "1";
    const r = await reserveDailyAsrBudget(120);
    expect(r.allowed).toBe(false);
  });

  it("defaults to 500 minutes/day when neither env is set", async () => {
    // 2 minutes ≤ 500 → allowed.
    const r = await reserveDailyAsrBudget(120);
    expect(r.allowed).toBe(true);
    // release() refunds the reservation.
    await r.release();
    expect(redisMock.zrem).toHaveBeenCalledTimes(1);
  });

  it("blocks once today's total exceeds the resolved limit", async () => {
    process.env.ASR_DAILY_MINUTES_LIMIT = "10";
    // Peer reservations already burned 9.5 min; this call adds 2 → 11.5 > 10.
    redisMock.zrange.mockResolvedValue(["a", "9.5", "mine", "2"]);
    const r = await reserveDailyAsrBudget(120);
    expect(r.allowed).toBe(false);
  });

  it("fails open when Redis is unavailable", async () => {
    getPublisherMock.mockImplementation(() => {
      throw new Error("redis down");
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const r = await reserveDailyAsrBudget(120);
    expect(r.allowed).toBe(true);
    warnSpy.mockRestore();
  });
});
