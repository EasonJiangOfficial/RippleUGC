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
  openAsrMeter,
  NOMINAL_ASR_SEC,
  nextAsrBudgetResetAt,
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
    // A failed-open reservation exposes no-op release/reconcile — safe to call.
    await r.reconcile(30);
    await r.release();
    expect(redisMock.zadd).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});

describe("reserveDailyAsrBudget — reconcile (rewrites the booked minutes)", () => {
  it("reconcile ZADDs the SAME member to the real minutes and refreshes the TTL", async () => {
    // Reserve 60s (1 min nominal). zrange shows only this member → under cap.
    redisMock.zrange.mockResolvedValue(["member-1", "1"]);
    const r = await reserveDailyAsrBudget(NOMINAL_ASR_SEC);
    expect(r.allowed).toBe(true);

    // The reserving ZADD used a unique member token at score 1 (60s/60).
    const reserveCall = redisMock.zadd.mock.calls[0];
    expect(reserveCall[1]).toBe(1);
    const member = reserveCall[2];

    redisMock.zadd.mockClear();
    redisMock.expire.mockClear();

    // Groq reported 135s of audio → reconcile rewrites the SAME member to
    // 135/60 = 2.25 minutes (NON-ZERO, NOT the nominal), and re-expires 48h.
    await r.reconcile(135);
    expect(redisMock.zadd).toHaveBeenCalledTimes(1);
    const reconcileCall = redisMock.zadd.mock.calls[0];
    expect(reconcileCall[0]).toBe(reserveCall[0]); // same day key
    expect(reconcileCall[1]).toBeCloseTo(135 / 60); // 2.25 min
    expect(reconcileCall[2]).toBe(member); // SAME member → score update
    expect(redisMock.expire).toHaveBeenCalledWith(reserveCall[0], 48 * 60 * 60);
  });

  it("reconcile does NOT re-enforce the cap (soft cap can overshoot)", async () => {
    process.env.ASR_DAILY_MINUTES_LIMIT = "10";
    redisMock.zrange.mockResolvedValue(["mine", "1"]);
    const r = await reserveDailyAsrBudget(NOMINAL_ASR_SEC);
    expect(r.allowed).toBe(true);
    const member = redisMock.zadd.mock.calls[0][2];
    redisMock.zrem.mockClear();

    // Reconcile to 30 minutes (1800s) — far over the 10-min cap. It must NOT
    // roll back (no zrem); the day may overshoot by the trailing row's length.
    await r.reconcile(30 * 60);
    expect(redisMock.zrem).not.toHaveBeenCalled();
    expect(redisMock.zadd).toHaveBeenLastCalledWith(asrBudgetKey(), 30, member);
  });

  it("reconcile is best-effort — a Redis throw is swallowed", async () => {
    redisMock.zrange.mockResolvedValue(["m", "1"]);
    const r = await reserveDailyAsrBudget(NOMINAL_ASR_SEC);
    redisMock.zadd.mockRejectedValueOnce(new Error("redis blip"));
    await expect(r.reconcile(90)).resolves.toBeUndefined();
  });

  it("a rolled-back (over-budget) reservation has a no-op reconcile", async () => {
    process.env.ASR_DAILY_MINUTES_LIMIT = "1";
    redisMock.zrange.mockResolvedValue(["a", "9.5", "mine", "2"]);
    const r = await reserveDailyAsrBudget(120);
    expect(r.allowed).toBe(false);
    redisMock.zadd.mockClear();
    await r.reconcile(300);
    expect(redisMock.zadd).not.toHaveBeenCalled();
  });
});

describe("openAsrMeter — reserve nominal → reconcile / refund", () => {
  it("reserves the nominal minute up front and is `allowed` under budget", async () => {
    redisMock.zrange.mockResolvedValue(["m", "1"]);
    const meter = await openAsrMeter();
    expect(meter.allowed).toBe(true);
    // Reserved NOMINAL_ASR_SEC → 1 minute.
    expect(redisMock.zadd.mock.calls[0][1]).toBe(NOMINAL_ASR_SEC / 60);
  });

  it("settle() reconciles the booking to the reported duration (NON-ZERO)", async () => {
    redisMock.zrange.mockResolvedValue(["m", "1"]);
    const meter = await openAsrMeter();
    const member = redisMock.zadd.mock.calls[0][2];
    redisMock.zadd.mockClear();

    meter.onAsrDuration(90); // Groq reported 90s
    await meter.settle();

    // 90/60 = 1.5 min written to the SAME member — the day now counts real,
    // NON-ZERO minutes (the bug was a 0-minute booking that never tripped).
    expect(redisMock.zadd).toHaveBeenCalledTimes(1);
    expect(redisMock.zadd.mock.calls[0][1]).toBeCloseTo(1.5);
    expect(redisMock.zadd.mock.calls[0][1]).toBeGreaterThan(0);
    expect(redisMock.zadd.mock.calls[0][2]).toBe(member);
  });

  it("settle() REFUNDS (zrem) when no duration was ever reported (nothing transcribed)", async () => {
    redisMock.zrange.mockResolvedValue(["m", "1"]);
    const meter = await openAsrMeter();
    const member = redisMock.zadd.mock.calls[0][2];
    redisMock.zrem.mockClear();

    // onAsrDuration never fired → cached/skipped/failed → refund the nominal.
    await meter.settle();
    expect(redisMock.zrem).toHaveBeenCalledWith(asrBudgetKey(), member);
  });

  it("settle() keeps the nominal booking when duration is reported null (unknown length)", async () => {
    redisMock.zrange.mockResolvedValue(["m", "1"]);
    const meter = await openAsrMeter();
    redisMock.zadd.mockClear();
    redisMock.zrem.mockClear();

    meter.onAsrDuration(null); // transcribed, but Groq gave no duration
    await meter.settle();
    // Reconciled to NOMINAL (kept the 1-min hold), NOT refunded.
    expect(redisMock.zrem).not.toHaveBeenCalled();
    expect(redisMock.zadd.mock.calls[0][1]).toBe(NOMINAL_ASR_SEC / 60);
  });

  it("settle() is idempotent — a second call does nothing", async () => {
    redisMock.zrange.mockResolvedValue(["m", "1"]);
    const meter = await openAsrMeter();
    meter.onAsrDuration(120);
    await meter.settle();
    redisMock.zadd.mockClear();
    redisMock.zrem.mockClear();
    await meter.settle();
    expect(redisMock.zadd).not.toHaveBeenCalled();
    expect(redisMock.zrem).not.toHaveBeenCalled();
  });

  it("an over-budget meter is not `allowed` and settle() books nothing", async () => {
    process.env.ASR_DAILY_MINUTES_LIMIT = "1";
    redisMock.zrange.mockResolvedValue(["a", "9.5", "mine", "1"]);
    const meter = await openAsrMeter();
    expect(meter.allowed).toBe(false);
    redisMock.zadd.mockClear();
    redisMock.zrem.mockClear();
    meter.onAsrDuration(120);
    await meter.settle();
    expect(redisMock.zadd).not.toHaveBeenCalled();
    expect(redisMock.zrem).not.toHaveBeenCalled();
  });
});

describe("nextAsrBudgetResetAt — F4 deferral boundary (next UTC midnight)", () => {
  it("returns the START of the NEXT UTC day for a mid-day instant", () => {
    const now = new Date("2026-07-13T14:37:12.500Z");
    const reset = nextAsrBudgetResetAt(now);
    expect(reset.toISOString()).toBe("2026-07-14T00:00:00.000Z");
    // Strictly in the future relative to `now` (so the selector gates the row
    // out for the rest of today).
    expect(reset.getTime()).toBeGreaterThan(now.getTime());
  });

  it("rolls to the next day even at one millisecond before UTC midnight (no off-by-one)", () => {
    const now = new Date("2026-07-13T23:59:59.999Z");
    expect(nextAsrBudgetResetAt(now).toISOString()).toBe("2026-07-14T00:00:00.000Z");
  });

  it("crosses month + year boundaries via Date.UTC arithmetic", () => {
    expect(nextAsrBudgetResetAt(new Date("2026-07-31T10:00:00Z")).toISOString()).toBe(
      "2026-08-01T00:00:00.000Z",
    );
    expect(nextAsrBudgetResetAt(new Date("2026-12-31T10:00:00Z")).toISOString()).toBe(
      "2027-01-01T00:00:00.000Z",
    );
  });

  it("a deferral stamped today is > now today but <= now after the day rolls over (re-selection semantics)", () => {
    // The worker selector gates on `asrDeferredUntil <= now()`. A row deferred
    // at 14:37 today must be EXCLUDED for the rest of today and INCLUDED once a
    // later instant is on the next UTC day — proving the "re-selected next
    // cycle after the budget resets" contract when combined with the gate.
    const stampedAt = new Date("2026-07-13T14:37:00Z");
    const deferUntil = nextAsrBudgetResetAt(stampedAt);

    const laterSameDay = new Date("2026-07-13T22:00:00Z");
    expect(deferUntil.getTime()).toBeGreaterThan(laterSameDay.getTime()); // still gated out

    const nextDay = new Date("2026-07-14T00:15:00Z");
    expect(deferUntil.getTime()).toBeLessThanOrEqual(nextDay.getTime()); // now eligible
  });
});
