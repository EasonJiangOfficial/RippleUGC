/**
 * The three-tier spend ladder that makes "a backfill can never break live
 * scraping" true by construction rather than by careful operation.
 *
 * These are the numbers the whole warm-mirroring design rests on, so they are
 * asserted rather than commented: warm stops at 45% of the day, bulk at 80%,
 * interactive at 100%. A warm backfill therefore halts with the entire bulk
 * band and the whole interactive reserve still untouched.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const readUsageStrict = vi.fn();
const sendCriticalAlert = vi.fn(async () => {});
const sendHealthAlertDigest = vi.fn(async () => {});

vi.mock("@/lib/capacity/counters", () => ({
  readUsageStrict: (...a: unknown[]) => readUsageStrict(...(a as [])),
}));
vi.mock("@/lib/redis-pubsub", () => ({
  getPublisher: vi.fn(() => ({ set: vi.fn(async () => "OK") })),
}));
// Mocked at the module boundary rather than spied on the namespace object:
// `alertBudgetExhausted` reaches it through a lazy `await import(...)`, and an
// ESM namespace is read-only, so a `vi.spyOn` there can silently fail to
// attach — which would make the "no alert for warm" assertion vacuously true.
vi.mock("@/lib/email/admin-alerts", () => ({
  sendCriticalAlert: (...a: unknown[]) => sendCriticalAlert(...(a as [])),
  sendHealthAlertDigest: (...a: unknown[]) => sendHealthAlertDigest(...(a as [])),
}));

const {
  tierThreshold,
  dailyLimit,
  checkTikTokApi23Budget,
  ensureTikTokApi23Budget,
  TikTokApi23BudgetExhaustedError,
} = await import("@/lib/scrape/tiktok-api23-budget");

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.RAPIDAPI_TIKTOK_API23_DAILY_LIMIT;
  delete process.env.RAPIDAPI_TIKTOK_API23_MONTHLY_LIMIT;
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("the spend ladder", () => {
  it("stacks warm < bulk < interactive with real gaps between them", () => {
    const limit = dailyLimit();
    expect(limit).toBe(6000);

    const warm = tierThreshold("warm", limit);
    const bulk = tierThreshold("bulk", limit);
    const interactive = tierThreshold("interactive", limit);

    expect(warm).toBe(2700);
    expect(bulk).toBe(4800);
    expect(interactive).toBe(6000);

    expect(warm).toBeLessThan(bulk);
    expect(bulk).toBeLessThan(interactive);

    // The property that matters operationally: when warm work stops, there is
    // still more than 2,000 calls of bulk headroom left for hashtag discovery
    // and the rotation fallback — the jobs that actually fill the feed.
    expect(bulk - warm).toBeGreaterThan(2000);
  });

  it("blocks warm while bulk and interactive are still allowed", async () => {
    // Today's spend sits between the warm and bulk ceilings.
    readUsageStrict.mockResolvedValue(3000);
    expect((await checkTikTokApi23Budget("warm")).allowed).toBe(false);
    expect((await checkTikTokApi23Budget("bulk")).allowed).toBe(true);
    expect((await checkTikTokApi23Budget("interactive")).allowed).toBe(true);
  });

  it("allows warm when the day is quiet (the measured ~1,031/day baseline)", async () => {
    readUsageStrict.mockResolvedValue(1031);
    expect((await checkTikTokApi23Budget("warm")).allowed).toBe(true);
    // ~1,669 calls of warm allowance on a normal day ≈ 520 videos.
    expect(tierThreshold("warm", dailyLimit()) - 1031).toBeGreaterThan(1600);
  });

  it("the warm allowance self-adjusts DOWN on a heavy live-scraping day", async () => {
    readUsageStrict.mockResolvedValue(2699);
    expect((await checkTikTokApi23Budget("warm")).allowed).toBe(true);
    readUsageStrict.mockResolvedValue(2700);
    expect((await checkTikTokApi23Budget("warm")).allowed).toBe(false);
  });

  it("still fails OPEN on a Redis error — a counter hiccup must not break scraping", async () => {
    readUsageStrict.mockRejectedValue(new Error("redis down"));
    // Unchanged pre-existing contract. This is precisely why the warm WORKER
    // also carries its own limiter: the budget gate is not a hard cap.
    expect((await checkTikTokApi23Budget("warm")).allowed).toBe(true);
  });

  it("respects an explicit daily-limit override for every tier", () => {
    process.env.RAPIDAPI_TIKTOK_API23_DAILY_LIMIT = "1000";
    expect(dailyLimit()).toBe(1000);
    expect(tierThreshold("warm", dailyLimit())).toBe(450);
    expect(tierThreshold("bulk", dailyLimit())).toBe(800);
  });
});

describe("warm exhaustion is a designed stop, not an incident", () => {
  it("throws the typed error so the resolve returns null cleanly", async () => {
    readUsageStrict.mockResolvedValue(2700);
    await expect(ensureTikTokApi23Budget("warm")).rejects.toBeInstanceOf(
      TikTokApi23BudgetExhaustedError,
    );
  });

  it("raises NO alert for warm — exhaustion there is the designed steady state", async () => {
    readUsageStrict.mockResolvedValue(2700);
    await expect(ensureTikTokApi23Budget("warm")).rejects.toThrow();
    // The alert is fire-and-forget; give the microtask queue a turn.
    await new Promise((r) => setTimeout(r, 0));
    expect(sendCriticalAlert).not.toHaveBeenCalled();
    expect(sendHealthAlertDigest).not.toHaveBeenCalled();
  });

  it("STILL alerts for bulk — proving the suppression above is warm-specific", async () => {
    // Two-sided on purpose. Without this case the test above would pass just as
    // happily if the mock never attached at all, or if alerting were broken
    // across every tier.
    readUsageStrict.mockResolvedValue(4800);
    await expect(ensureTikTokApi23Budget("bulk")).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 0));
    expect(sendHealthAlertDigest).toHaveBeenCalledTimes(1);
    expect(sendCriticalAlert).not.toHaveBeenCalled();
  });

  it("STILL sends a CRITICAL alert for interactive", async () => {
    readUsageStrict.mockResolvedValue(6000);
    await expect(ensureTikTokApi23Budget("interactive")).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 0));
    expect(sendCriticalAlert).toHaveBeenCalledTimes(1);
  });
});
