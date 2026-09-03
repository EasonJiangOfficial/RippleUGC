/**
 * lib/scrape/youtube-data-budget.ts — the daily QUOTA-UNIT gate for the
 * YouTube Data API v3.
 *
 * The distinguishing property versus the two RapidAPI budgets it mirrors is
 * that spend is measured in UNITS, not calls: `search.list` costs 100 while
 * every endpoint we use costs 1. These tests pin that a caller's declared cost
 * is what is checked, so a future 100-unit call cannot slip past a gate that
 * only ever counted to one.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { redisMock, sendCriticalAlertMock, sendDigestMock, meterMock } =
  vi.hoisted(() => ({
    redisMock: { get: vi.fn(), set: vi.fn() },
    sendCriticalAlertMock: vi.fn(),
    sendDigestMock: vi.fn(),
    meterMock: vi.fn(),
  }));

vi.mock("@/lib/redis-pubsub", () => ({ getPublisher: () => redisMock }));
vi.mock("@/lib/email/admin-alerts", () => ({
  sendCriticalAlert: sendCriticalAlertMock,
  sendHealthAlertDigest: sendDigestMock,
}));
vi.mock("@/lib/capacity/instrument", () => ({ meterYouTubeApiUnits: meterMock }));

import {
  dailyUnitLimit,
  tierUnitThreshold,
  checkYouTubeUnitBudget,
  ensureYouTubeUnitBudget,
  burnRemainingYouTubeBudget,
  YouTubeUnitBudgetExhaustedError,
  YOUTUBE_DATA_PROVIDER_ID,
} from "../youtube-data-budget";

beforeEach(() => {
  redisMock.get.mockReset().mockResolvedValue(null);
  redisMock.set.mockReset().mockResolvedValue("OK");
  sendCriticalAlertMock.mockReset().mockResolvedValue([]);
  sendDigestMock.mockReset().mockResolvedValue([]);
  meterMock.mockReset();
  delete process.env.YOUTUBE_DATA_API_DAILY_UNIT_LIMIT;
});

describe("dailyUnitLimit", () => {
  it("falls back to 9,000 — Google's 10,000 grant, derated 10%", () => {
    expect(dailyUnitLimit()).toBe(9000);
  });

  it("honours the explicit ops knob", () => {
    process.env.YOUTUBE_DATA_API_DAILY_UNIT_LIMIT = "4000";
    expect(dailyUnitLimit()).toBe(4000);
  });

  it("ignores a non-positive or unparseable knob", () => {
    process.env.YOUTUBE_DATA_API_DAILY_UNIT_LIMIT = "0";
    expect(dailyUnitLimit()).toBe(9000);
    process.env.YOUTUBE_DATA_API_DAILY_UNIT_LIMIT = "lots";
    expect(dailyUnitLimit()).toBe(9000);
  });

  it("blocks bulk at 80% and interactive at 100%", () => {
    expect(tierUnitThreshold("bulk", 9000)).toBe(7200);
    expect(tierUnitThreshold("interactive", 9000)).toBe(9000);
  });
});

describe("the gate counts UNITS, not calls", () => {
  it("allows a 1-unit call that fits and refuses one that does not", async () => {
    process.env.YOUTUBE_DATA_API_DAILY_UNIT_LIMIT = "100";
    redisMock.get.mockResolvedValue("99");
    await expect(checkYouTubeUnitBudget("interactive", 1)).resolves.toMatchObject({
      allowed: true,
      spent: 99,
    });
    redisMock.get.mockResolvedValue("100");
    await expect(checkYouTubeUnitBudget("interactive", 1)).resolves.toMatchObject({
      allowed: false,
    });
  });

  it("refuses a 100-unit call that a 1-unit-per-call gate would have waved through", async () => {
    process.env.YOUTUBE_DATA_API_DAILY_UNIT_LIMIT = "100";
    redisMock.get.mockResolvedValue("50");
    // 50 + 1 fits; 50 + 100 does not. This is the search.list case.
    await expect(checkYouTubeUnitBudget("interactive", 1)).resolves.toMatchObject({
      allowed: true,
    });
    await expect(
      checkYouTubeUnitBudget("interactive", 100),
    ).resolves.toMatchObject({ allowed: false });
  });

  it("reserves the top 20% for interactive work", async () => {
    process.env.YOUTUBE_DATA_API_DAILY_UNIT_LIMIT = "100";
    redisMock.get.mockResolvedValue("80");
    await expect(checkYouTubeUnitBudget("bulk", 1)).resolves.toMatchObject({
      allowed: false,
    });
    await expect(checkYouTubeUnitBudget("interactive", 1)).resolves.toMatchObject({
      allowed: true,
    });
  });

  it("fails OPEN when Redis is unreadable — a cost guard, not a correctness guard", async () => {
    redisMock.get.mockRejectedValue(new Error("redis down"));
    await expect(checkYouTubeUnitBudget("bulk", 3)).resolves.toMatchObject({
      allowed: true,
      spent: 0,
    });
  });

  it("reads the day bucket for this provider id", async () => {
    await checkYouTubeUnitBudget("bulk", 1);
    expect(YOUTUBE_DATA_PROVIDER_ID).toBe("google:youtube-data-v3");
    expect(String(redisMock.get.mock.calls[0][0])).toContain(
      "usage:google:youtube-data-v3:",
    );
  });
});

describe("quota exhaustion refuses further calls", () => {
  it("throws a typed error rather than letting the call through", async () => {
    process.env.YOUTUBE_DATA_API_DAILY_UNIT_LIMIT = "10";
    redisMock.get.mockResolvedValue("10");
    await expect(ensureYouTubeUnitBudget("interactive", 1)).rejects.toBeInstanceOf(
      YouTubeUnitBudgetExhaustedError,
    );
  });

  it("alerts once per tier per day, CRITICAL for interactive", async () => {
    process.env.YOUTUBE_DATA_API_DAILY_UNIT_LIMIT = "10";
    redisMock.get.mockResolvedValue("10");
    await expect(ensureYouTubeUnitBudget("interactive", 1)).rejects.toThrow();
    await new Promise((r) => setImmediate(r));
    expect(sendCriticalAlertMock).toHaveBeenCalledTimes(1);

    // Second block the same day: SET NX loses the race, so no second email.
    redisMock.set.mockResolvedValue(null);
    await expect(ensureYouTubeUnitBudget("interactive", 1)).rejects.toThrow();
    await new Promise((r) => setImmediate(r));
    expect(sendCriticalAlertMock).toHaveBeenCalledTimes(1);
  });

  it("bulk exhaustion is a WARN digest, not a CRITICAL email", async () => {
    process.env.YOUTUBE_DATA_API_DAILY_UNIT_LIMIT = "10";
    redisMock.get.mockResolvedValue("9");
    await expect(ensureYouTubeUnitBudget("bulk", 1)).rejects.toThrow();
    await new Promise((r) => setImmediate(r));
    expect(sendDigestMock).toHaveBeenCalledTimes(1);
    expect(sendCriticalAlertMock).not.toHaveBeenCalled();
  });

  it("a real 403 from Google burns the rest of the local budget", () => {
    process.env.YOUTUBE_DATA_API_DAILY_UNIT_LIMIT = "1234";
    burnRemainingYouTubeBudget();
    expect(meterMock).toHaveBeenCalledWith(1234);
  });

  it("passes through when there is budget", async () => {
    redisMock.get.mockResolvedValue("0");
    await expect(ensureYouTubeUnitBudget("bulk", 3)).resolves.toBeUndefined();
  });
});
