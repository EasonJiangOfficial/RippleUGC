/**
 * Tests for the looter2 daily call budget (lib/scrape/looter2-budget.ts).
 *
 * Covers:
 *   - dailyLimit derivation: explicit env / derived from the monthly knob /
 *     hard 2,250 fallback (the real 75k plan; explicitly NOT the capacity 100k
 *     placeholder, and no longer the stale 15k-plan 450).
 *   - checkLooter2Budget thresholds: bulk blocked at 80% while interactive
 *     is still allowed; both blocked at 100%; fail-OPEN on Redis errors.
 *   - ensureLooter2Budget: typed Looter2BudgetExhaustedError; once-per-day
 *     alert via SET NX EX (bulk → WARN digest, interactive → CRITICAL).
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
  checkLooter2Budget,
  ensureLooter2Budget,
  Looter2BudgetExhaustedError,
  LOOTER2_PROVIDER_ID,
} from "../looter2-budget";

beforeEach(() => {
  redisMock.get.mockReset().mockResolvedValue(null);
  redisMock.set.mockReset().mockResolvedValue("OK");
  sendCriticalAlertMock.mockReset().mockResolvedValue([]);
  sendDigestMock.mockReset().mockResolvedValue([]);
  delete process.env.RAPIDAPI_INSTAGRAM_LOOTER2_DAILY_LIMIT;
  delete process.env.RAPIDAPI_INSTAGRAM_LOOTER2_MONTHLY_LIMIT;
});

afterEach(() => {
  delete process.env.RAPIDAPI_INSTAGRAM_LOOTER2_DAILY_LIMIT;
  delete process.env.RAPIDAPI_INSTAGRAM_LOOTER2_MONTHLY_LIMIT;
});

// ─── dailyLimit derivation ──────────────────────────────────────────────────

describe("dailyLimit", () => {
  it("uses the explicit RAPIDAPI_INSTAGRAM_LOOTER2_DAILY_LIMIT env when set", () => {
    process.env.RAPIDAPI_INSTAGRAM_LOOTER2_DAILY_LIMIT = "600";
    // Monthly knob present too — the explicit daily knob must win.
    process.env.RAPIDAPI_INSTAGRAM_LOOTER2_MONTHLY_LIMIT = "15000";
    expect(dailyLimit()).toBe(600);
  });

  it("derives floor(monthly / 30 × 0.9) from the monthly knob (15,000 → 450)", () => {
    process.env.RAPIDAPI_INSTAGRAM_LOOTER2_MONTHLY_LIMIT = "15000";
    expect(dailyLimit()).toBe(450);
  });

  it("derivation floors fractional results (10,000 → 300)", () => {
    process.env.RAPIDAPI_INSTAGRAM_LOOTER2_MONTHLY_LIMIT = "10000";
    expect(dailyLimit()).toBe(Math.floor((10000 / 30) * 0.9)); // 300
  });

  it("falls back to 7,500 when neither env is set — the REAL 250k plan, NOT the 100k capacity placeholder", () => {
    // lib/capacity/limits.ts ships a 100,000/month placeholder default;
    // deriving from it would yield 3,000/day and UNDERSHOOT the plan. The hard
    // fallback tracks the real contracted plan (250,000/month "Mega" → 7,500/
    // day) so a runtime missing the env doesn't false-alarm the CRITICAL
    // budget-exhausted alert.
    //
    // This is a regression pin, not a formality: while this constant still
    // read 2,250 (the superseded 75k plan), a local maintenance run with no
    // env var refused after ONE billed call and aborted the ref-placeholder
    // orphan repair — with the real plan ~17% consumed. Update this number
    // and the module constant together whenever the plan changes.
    expect(dailyLimit()).toBe(7500);
    expect(dailyLimit()).not.toBe(3000);
    expect(dailyLimit()).not.toBe(2250); // the stale 75k-plan value is gone
    expect(dailyLimit()).not.toBe(450); // the stale 15k-plan value is gone
  });

  it("a malformed daily env falls through to the monthly derivation", () => {
    process.env.RAPIDAPI_INSTAGRAM_LOOTER2_DAILY_LIMIT = "not-a-number";
    process.env.RAPIDAPI_INSTAGRAM_LOOTER2_MONTHLY_LIMIT = "15000";
    expect(dailyLimit()).toBe(450);
  });

  it("a zero/negative daily env is rejected (falls back to the hard 7,500)", () => {
    process.env.RAPIDAPI_INSTAGRAM_LOOTER2_DAILY_LIMIT = "0";
    expect(dailyLimit()).toBe(7500);
  });
});

// ─── tierThreshold ──────────────────────────────────────────────────────────

describe("tierThreshold", () => {
  it("bulk ceiling is 80% of the limit (floored); interactive is 100%", () => {
    expect(tierThreshold("bulk", 450)).toBe(360);
    expect(tierThreshold("interactive", 450)).toBe(450);
  });
});

// ─── checkLooter2Budget — two-tier gate ─────────────────────────────────────

describe("checkLooter2Budget", () => {
  beforeEach(() => {
    process.env.RAPIDAPI_INSTAGRAM_LOOTER2_MONTHLY_LIMIT = "15000"; // limit 450
  });

  it("reads today's spend from the per-DAY usage counter key", async () => {
    redisMock.get.mockResolvedValueOnce("10");
    await checkLooter2Budget("bulk");
    expect(redisMock.get).toHaveBeenCalledWith(
      expect.stringMatching(
        new RegExp(`^usage:${LOOTER2_PROVIDER_ID}:\\d{4}-\\d{2}-\\d{2}$`),
      ),
    );
  });

  it("allows both tiers under the bulk ceiling (spent=359/450)", async () => {
    redisMock.get.mockResolvedValue("359");
    expect(await checkLooter2Budget("bulk")).toEqual({
      allowed: true,
      spent: 359,
      limit: 450,
    });
    expect(await checkLooter2Budget("interactive")).toEqual({
      allowed: true,
      spent: 359,
      limit: 450,
    });
  });

  it("blocks bulk at 80% while interactive is still allowed (spent=360/450)", async () => {
    redisMock.get.mockResolvedValue("360");
    expect((await checkLooter2Budget("bulk")).allowed).toBe(false);
    expect((await checkLooter2Budget("interactive")).allowed).toBe(true);
  });

  it("blocks BOTH tiers at 100% (spent=450/450)", async () => {
    redisMock.get.mockResolvedValue("450");
    expect((await checkLooter2Budget("bulk")).allowed).toBe(false);
    expect((await checkLooter2Budget("interactive")).allowed).toBe(false);
  });

  it("fails OPEN (allowed + warn log) when Redis is unreadable", async () => {
    redisMock.get.mockRejectedValue(new Error("redis down"));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const bulk = await checkLooter2Budget("bulk");
    const interactive = await checkLooter2Budget("interactive");

    expect(bulk.allowed).toBe(true);
    expect(interactive.allowed).toBe(true);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("failing OPEN"),
      expect.stringContaining("redis down"),
    );
    warnSpy.mockRestore();
  });
});

// ─── ensureLooter2Budget — typed error + once-per-day alerts ────────────────

describe("ensureLooter2Budget", () => {
  beforeEach(() => {
    process.env.RAPIDAPI_INSTAGRAM_LOOTER2_MONTHLY_LIMIT = "15000"; // limit 450
  });

  it("resolves quietly when the tier is under budget", async () => {
    redisMock.get.mockResolvedValue("100");
    await expect(ensureLooter2Budget("bulk")).resolves.toBeUndefined();
    expect(redisMock.set).not.toHaveBeenCalled();
    expect(sendDigestMock).not.toHaveBeenCalled();
    expect(sendCriticalAlertMock).not.toHaveBeenCalled();
  });

  it("throws the typed error with tier/spent/limit when bulk is blocked", async () => {
    redisMock.get.mockResolvedValue("360");
    const err = await ensureLooter2Budget("bulk").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Looter2BudgetExhaustedError);
    const typed = err as Looter2BudgetExhaustedError;
    expect(typed.name).toBe("Looter2BudgetExhaustedError");
    expect(typed.tier).toBe("bulk");
    expect(typed.spent).toBe(360);
    expect(typed.limit).toBe(450);
    expect(typed.message).toContain("tier=bulk");
  });

  it("bulk exhaustion fires ONE WARN digest alert, deduped via SET NX EX", async () => {
    redisMock.get.mockResolvedValue("400");
    await expect(ensureLooter2Budget("bulk")).rejects.toThrow(
      Looter2BudgetExhaustedError,
    );

    await vi.waitFor(() => expect(sendDigestMock).toHaveBeenCalledTimes(1));
    // Dedupe key: SET <key> 1 EX <ttl> NX
    expect(redisMock.set).toHaveBeenCalledWith(
      expect.stringMatching(/^looter2:budget-alert:bulk:\d{4}-\d{2}-\d{2}$/),
      "1",
      "EX",
      48 * 60 * 60,
      "NX",
    );
    const [rows] = sendDigestMock.mock.calls[0];
    expect(rows).toHaveLength(1);
    expect(rows[0].severity).toBe("WARN");
    expect(rows[0].source).toBe("looter2-budget");
    expect(rows[0].code).toBe("bulk-budget-exhausted");
    expect(sendCriticalAlertMock).not.toHaveBeenCalled();
  });

  it("interactive exhaustion (100%) fires the CRITICAL immediate alert", async () => {
    redisMock.get.mockResolvedValue("450");
    await expect(ensureLooter2Budget("interactive")).rejects.toThrow(
      Looter2BudgetExhaustedError,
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
    redisMock.get.mockResolvedValue("400");
    redisMock.set.mockResolvedValue(null); // NX lost — someone alerted today
    await expect(ensureLooter2Budget("bulk")).rejects.toThrow(
      Looter2BudgetExhaustedError,
    );

    // Give the fire-and-forget path a tick to (not) fire.
    await new Promise((r) => setTimeout(r, 0));
    expect(sendDigestMock).not.toHaveBeenCalled();
    expect(sendCriticalAlertMock).not.toHaveBeenCalled();
  });

  it("still throws the typed error when the alert path itself fails", async () => {
    redisMock.get.mockResolvedValue("450");
    redisMock.set.mockRejectedValue(new Error("redis write down"));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(ensureLooter2Budget("interactive")).rejects.toThrow(
      Looter2BudgetExhaustedError,
    );
    await new Promise((r) => setTimeout(r, 0));
    warnSpy.mockRestore();
    expect(sendCriticalAlertMock).not.toHaveBeenCalled();
  });
});
