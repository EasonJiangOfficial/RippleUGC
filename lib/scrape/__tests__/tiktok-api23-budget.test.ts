/**
 * Tests for the tiktok-api23 daily call budget (lib/scrape/tiktok-api23-budget.ts,
 * PR-A item 9) — mirrors lib/scrape/__tests__/looter2-budget.test.ts exactly,
 * scoped to the tiktok-api23 provider.
 *
 * Covers:
 *   - dailyLimit derivation: explicit env / derived from the monthly knob /
 *     hard 6,000 fallback (the 200k/month Pro plan; explicitly NOT the
 *     capacity 100k placeholder that lib/capacity/limits.ts ships for this
 *     same provider id).
 *   - checkTikTokApi23Budget thresholds: bulk blocked at 80% while
 *     interactive is still allowed; both blocked at 100%; fail-OPEN on
 *     Redis errors.
 *   - ensureTikTokApi23Budget: typed TikTokApi23BudgetExhaustedError;
 *     once-per-day alert via SET NX EX (bulk → WARN digest, interactive →
 *     CRITICAL).
 *   - The exact Redis key family read is `usage:rapidapi:tiktok-api23:<date>`
 *     — the SAME key meterRapidApiRequest("rapidapi:tiktok-api23") writes
 *     (lib/capacity/instrument.ts → lib/capacity/counters.ts usageKey).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { redisMock, sendCriticalAlertMock, sendDigestMock } = vi.hoisted(() => ({
  redisMock: {
    get: vi.fn(),
    set: vi.fn(),
  },
  sendCriticalAlertMock: vi.fn(),
  sendDigestMock: vi.fn(),
}));

vi.mock("@/lib/redis-pubsub", () => ({ getPublisher: () => redisMock }));
vi.mock("@/lib/email/admin-alerts", () => ({
  sendCriticalAlert: sendCriticalAlertMock,
  sendHealthAlertDigest: sendDigestMock,
}));

import {
  dailyLimit,
  tierThreshold,
  checkTikTokApi23Budget,
  ensureTikTokApi23Budget,
  TikTokApi23BudgetExhaustedError,
  TIKTOK_API23_PROVIDER_ID,
} from "../tiktok-api23-budget";

beforeEach(() => {
  redisMock.get.mockReset().mockResolvedValue(null);
  redisMock.set.mockReset().mockResolvedValue("OK");
  sendCriticalAlertMock.mockReset().mockResolvedValue([]);
  sendDigestMock.mockReset().mockResolvedValue([]);
  delete process.env.RAPIDAPI_TIKTOK_API23_DAILY_LIMIT;
  delete process.env.RAPIDAPI_TIKTOK_API23_MONTHLY_LIMIT;
});

afterEach(() => {
  delete process.env.RAPIDAPI_TIKTOK_API23_DAILY_LIMIT;
  delete process.env.RAPIDAPI_TIKTOK_API23_MONTHLY_LIMIT;
});

// ─── Redis key family — must match meterRapidApiRequest's write side ───────

describe("TIKTOK_API23_PROVIDER_ID", () => {
  it("is the exact id meterRapidApiRequest is called with at the TikTok call sites", () => {
    // meterRapidApiRequest("rapidapi:tiktok-api23") writes
    // usage:rapidapi:tiktok-api23:<YYYY-MM-DD> via incrUsage's day bucket
    // (lib/capacity/counters.ts). This constant must be that SAME id so
    // readUsageStrict(TIKTOK_API23_PROVIDER_ID, "day") reads what the call
    // sites actually wrote — not a parallel, never-incremented key.
    expect(TIKTOK_API23_PROVIDER_ID).toBe("rapidapi:tiktok-api23");
  });
});

// ─── dailyLimit derivation ──────────────────────────────────────────────────

describe("dailyLimit", () => {
  it("uses the explicit RAPIDAPI_TIKTOK_API23_DAILY_LIMIT env when set", () => {
    process.env.RAPIDAPI_TIKTOK_API23_DAILY_LIMIT = "800";
    process.env.RAPIDAPI_TIKTOK_API23_MONTHLY_LIMIT = "200000";
    expect(dailyLimit()).toBe(800);
  });

  it("derives floor(monthly / 30 × 0.9) from the monthly knob (200,000 → 6,000)", () => {
    process.env.RAPIDAPI_TIKTOK_API23_MONTHLY_LIMIT = "200000";
    expect(dailyLimit()).toBe(6000);
  });

  it("derivation floors fractional results (100,000 → 3,000)", () => {
    process.env.RAPIDAPI_TIKTOK_API23_MONTHLY_LIMIT = "100000";
    expect(dailyLimit()).toBe(Math.floor((100000 / 30) * 0.9)); // 3000
  });

  it("falls back to 6,000 when neither env is set — the REAL 200k Pro plan, NOT the 100k capacity placeholder", () => {
    // lib/capacity/limits.ts ships a 100,000/month placeholder default for
    // this SAME provider id ("CONFIRM real contracted value") — deriving
    // from it would yield 3,000/day and undershoot the real Pro plan.
    expect(dailyLimit()).toBe(6000);
    expect(dailyLimit()).not.toBe(3000);
  });

  it("a malformed daily env falls through to the monthly derivation", () => {
    process.env.RAPIDAPI_TIKTOK_API23_DAILY_LIMIT = "not-a-number";
    process.env.RAPIDAPI_TIKTOK_API23_MONTHLY_LIMIT = "200000";
    expect(dailyLimit()).toBe(6000);
  });

  it("a zero/negative daily env is rejected (falls back to the hard 6,000)", () => {
    process.env.RAPIDAPI_TIKTOK_API23_DAILY_LIMIT = "-5";
    expect(dailyLimit()).toBe(6000);
  });
});

// ─── tierThreshold ──────────────────────────────────────────────────────────

describe("tierThreshold", () => {
  it("bulk ceiling is 80% of the limit (floored); interactive is 100%", () => {
    expect(tierThreshold("bulk", 6000)).toBe(4800);
    expect(tierThreshold("interactive", 6000)).toBe(6000);
  });
});

// ─── checkTikTokApi23Budget — two-tier gate ─────────────────────────────────

describe("checkTikTokApi23Budget", () => {
  beforeEach(() => {
    process.env.RAPIDAPI_TIKTOK_API23_MONTHLY_LIMIT = "200000"; // limit 6000
  });

  it("reads today's spend from the per-DAY usage counter key", async () => {
    redisMock.get.mockResolvedValueOnce("10");
    await checkTikTokApi23Budget("bulk");
    expect(redisMock.get).toHaveBeenCalledWith(
      expect.stringMatching(
        new RegExp(`^usage:${TIKTOK_API23_PROVIDER_ID}:\\d{4}-\\d{2}-\\d{2}$`),
      ),
    );
  });

  it("allows both tiers under the bulk ceiling (spent=4799/6000)", async () => {
    redisMock.get.mockResolvedValue("4799");
    expect(await checkTikTokApi23Budget("bulk")).toEqual({
      allowed: true,
      spent: 4799,
      limit: 6000,
    });
    expect(await checkTikTokApi23Budget("interactive")).toEqual({
      allowed: true,
      spent: 4799,
      limit: 6000,
    });
  });

  it("blocks bulk at 80% while interactive is still allowed (spent=4800/6000)", async () => {
    redisMock.get.mockResolvedValue("4800");
    expect((await checkTikTokApi23Budget("bulk")).allowed).toBe(false);
    expect((await checkTikTokApi23Budget("interactive")).allowed).toBe(true);
  });

  it("blocks BOTH tiers at 100% (spent=6000/6000)", async () => {
    redisMock.get.mockResolvedValue("6000");
    expect((await checkTikTokApi23Budget("bulk")).allowed).toBe(false);
    expect((await checkTikTokApi23Budget("interactive")).allowed).toBe(false);
  });

  it("fails OPEN (allowed + warn log) when Redis is unreadable", async () => {
    redisMock.get.mockRejectedValue(new Error("redis down"));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const bulk = await checkTikTokApi23Budget("bulk");
    const interactive = await checkTikTokApi23Budget("interactive");

    expect(bulk.allowed).toBe(true);
    expect(interactive.allowed).toBe(true);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("failing OPEN"),
      expect.stringContaining("redis down"),
    );
    warnSpy.mockRestore();
  });
});

// ─── ensureTikTokApi23Budget — typed error + once-per-day alerts ───────────

describe("ensureTikTokApi23Budget", () => {
  beforeEach(() => {
    process.env.RAPIDAPI_TIKTOK_API23_MONTHLY_LIMIT = "200000"; // limit 6000
  });

  it("resolves quietly when the tier is under budget", async () => {
    redisMock.get.mockResolvedValue("100");
    await expect(ensureTikTokApi23Budget("bulk")).resolves.toBeUndefined();
    expect(redisMock.set).not.toHaveBeenCalled();
    expect(sendDigestMock).not.toHaveBeenCalled();
    expect(sendCriticalAlertMock).not.toHaveBeenCalled();
  });

  it("throws the typed error with tier/spent/limit when bulk is blocked", async () => {
    redisMock.get.mockResolvedValue("4800");
    const err = await ensureTikTokApi23Budget("bulk").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TikTokApi23BudgetExhaustedError);
    const typed = err as TikTokApi23BudgetExhaustedError;
    expect(typed.name).toBe("TikTokApi23BudgetExhaustedError");
    expect(typed.tier).toBe("bulk");
    expect(typed.spent).toBe(4800);
    expect(typed.limit).toBe(6000);
    expect(typed.message).toContain("tier=bulk");
  });

  it("bulk exhaustion fires ONE WARN digest alert, deduped via SET NX EX", async () => {
    redisMock.get.mockResolvedValue("5000");
    await expect(ensureTikTokApi23Budget("bulk")).rejects.toThrow(
      TikTokApi23BudgetExhaustedError,
    );

    await vi.waitFor(() => expect(sendDigestMock).toHaveBeenCalledTimes(1));
    expect(redisMock.set).toHaveBeenCalledWith(
      expect.stringMatching(/^tiktok-api23:budget-alert:bulk:\d{4}-\d{2}-\d{2}$/),
      "1",
      "EX",
      48 * 60 * 60,
      "NX",
    );
    const [rows] = sendDigestMock.mock.calls[0];
    expect(rows).toHaveLength(1);
    expect(rows[0].severity).toBe("WARN");
    expect(rows[0].source).toBe("tiktok-api23-budget");
    expect(rows[0].code).toBe("bulk-budget-exhausted");
    expect(sendCriticalAlertMock).not.toHaveBeenCalled();
  });

  it("interactive exhaustion (100%) fires the CRITICAL immediate alert", async () => {
    redisMock.get.mockResolvedValue("6000");
    await expect(ensureTikTokApi23Budget("interactive")).rejects.toThrow(
      TikTokApi23BudgetExhaustedError,
    );

    await vi.waitFor(() =>
      expect(sendCriticalAlertMock).toHaveBeenCalledTimes(1),
    );
    const [row] = sendCriticalAlertMock.mock.calls[0];
    expect(row.severity).toBe("CRITICAL");
    expect(row.code).toBe("interactive-budget-exhausted");
    expect(sendDigestMock).not.toHaveBeenCalled();
  });

  it("does NOT alert again when the dedupe key is already claimed", async () => {
    redisMock.get.mockResolvedValue("5000");
    redisMock.set.mockResolvedValue(null); // NX lost — someone alerted today
    await expect(ensureTikTokApi23Budget("bulk")).rejects.toThrow(
      TikTokApi23BudgetExhaustedError,
    );

    await new Promise((r) => setTimeout(r, 0));
    expect(sendDigestMock).not.toHaveBeenCalled();
    expect(sendCriticalAlertMock).not.toHaveBeenCalled();
  });

  it("still throws the typed error when the alert path itself fails", async () => {
    redisMock.get.mockResolvedValue("6000");
    redisMock.set.mockRejectedValue(new Error("redis write down"));
    await expect(ensureTikTokApi23Budget("interactive")).rejects.toThrow(
      TikTokApi23BudgetExhaustedError,
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(sendCriticalAlertMock).not.toHaveBeenCalled();
  });
});
