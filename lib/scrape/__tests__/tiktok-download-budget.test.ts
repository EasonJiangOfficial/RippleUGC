/**
 * Tests for the tiktok-api23 `/api/download/*` endpoint quota gate
 * (lib/scrape/tiktok-download-budget.ts) — the quota that is SEPARATE from
 * the plan-wide 200,000/month one, and that transcripts could otherwise
 * consume out from under video playback.
 *
 * Pins:
 *   - the bulk tier (transcripts) is refused at its 80% ceiling while the
 *     interactive tier (playback) still passes;
 *   - a counter error fails OPEN;
 *   - a header-provided remaining count is preferred over the local counter;
 *   - exhaustion raises the alert once, deduped (bulk → WARN digest,
 *     interactive → CRITICAL), with the same severity logic as
 *     looter2-budget.ts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { redisMock, sendCriticalAlertMock, sendDigestMock } = vi.hoisted(() => ({
  redisMock: {
    get: vi.fn(),
    set: vi.fn(),
    incrby: vi.fn(),
    expire: vi.fn(),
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
  tierThreshold,
  checkTikTokDownloadBudget,
  ensureTikTokDownloadBudget,
  captureDownloadQuotaHeaders,
  TikTokDownloadBudgetExhaustedError,
  TIKTOK_DOWNLOAD_PROVIDER_ID,
  DOWNLOAD_QUOTA_SNAPSHOT_KEY,
  OBSERVED_DOWNLOAD_LIMIT,
  BULK_BLOCK_FRACTION,
} from "../tiktok-download-budget";
import { usageKey } from "@/lib/capacity/counters";

/** The day-counter key this module reads. */
const DAY_KEY = () => usageKey(TIKTOK_DOWNLOAD_PROVIDER_ID, "day");

/**
 * Wire redis.get so the snapshot key and the day-counter key answer
 * independently. `snapshot` of null means "no live snapshot" (window rolled
 * or cold start).
 */
function wireRedis(snapshot: unknown, localCount: number) {
  redisMock.get.mockImplementation(async (key: string) => {
    if (key === DOWNLOAD_QUOTA_SNAPSHOT_KEY) {
      return snapshot === null ? null : JSON.stringify(snapshot);
    }
    if (key === DAY_KEY()) return String(localCount);
    return null;
  });
}

beforeEach(() => {
  redisMock.get.mockReset().mockResolvedValue(null);
  redisMock.set.mockReset().mockResolvedValue("OK");
  redisMock.incrby.mockReset().mockResolvedValue(1);
  redisMock.expire.mockReset().mockResolvedValue(1);
  sendCriticalAlertMock.mockReset().mockResolvedValue([]);
  sendDigestMock.mockReset().mockResolvedValue([]);
  delete process.env.RAPIDAPI_TIKTOK_DOWNLOAD_ENDPOINTS_LIMIT;
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  delete process.env.RAPIDAPI_TIKTOK_DOWNLOAD_ENDPOINTS_LIMIT;
  vi.restoreAllMocks();
});

describe("TIKTOK_DOWNLOAD_PROVIDER_ID", () => {
  it("is a DIFFERENT counter id from the plan-wide tiktok-api23 one", () => {
    // The whole bug is that the plan-wide gate counts ~6,000/day while this
    // endpoint family allows 500 per window. They must not share a counter.
    expect(TIKTOK_DOWNLOAD_PROVIDER_ID).toBe("rapidapi:tiktok-api23:download");
    expect(TIKTOK_DOWNLOAD_PROVIDER_ID).not.toBe("rapidapi:tiktok-api23");
  });
});

describe("tierThreshold", () => {
  it("reserves the top 20% of the quota for playback", () => {
    expect(tierThreshold("bulk", 500)).toBe(400);
    expect(tierThreshold("interactive", 500)).toBe(500);
    expect(BULK_BLOCK_FRACTION).toBe(0.8);
  });
});

describe("tiering — transcripts must never starve playback", () => {
  it("refuses BULK at the 80% ceiling while INTERACTIVE still passes", async () => {
    // 400 of 500 spent per the provider's own headers: exactly the bulk
    // ceiling, 100 calls of playback headroom still untouched.
    wireRedis(
      { remaining: 100, limit: 500, localAtCapture: 0, capturedAt: "x" },
      0,
    );

    const bulk = await checkTikTokDownloadBudget("bulk");
    expect(bulk.allowed).toBe(false);
    expect(bulk.spent).toBe(400);

    const interactive = await checkTikTokDownloadBudget("interactive");
    expect(interactive.allowed).toBe(true);
    expect(interactive.spent).toBe(400);
  });

  it("refuses INTERACTIVE only when the quota is genuinely gone", async () => {
    wireRedis({ remaining: 0, limit: 500, localAtCapture: 0, capturedAt: "x" }, 0);
    expect((await checkTikTokDownloadBudget("interactive")).allowed).toBe(false);
  });

  it("still allows BULK one call below the ceiling", async () => {
    wireRedis(
      { remaining: 101, limit: 500, localAtCapture: 0, capturedAt: "x" },
      0,
    );
    const bulk = await checkTikTokDownloadBudget("bulk");
    expect(bulk.spent).toBe(399);
    expect(bulk.allowed).toBe(true);
  });
});

describe("fail-open contract", () => {
  it("ALLOWS the request when the counter read throws", async () => {
    redisMock.get.mockRejectedValue(new Error("ECONNREFUSED"));
    for (const tier of ["interactive", "bulk"] as const) {
      const check = await checkTikTokDownloadBudget(tier);
      expect(check.allowed).toBe(true);
      expect(check.spent).toBe(0);
    }
  });

  it("does not throw out of the gate when the counter read throws", async () => {
    redisMock.get.mockRejectedValue(new Error("ECONNREFUSED"));
    await expect(ensureTikTokDownloadBudget("bulk")).resolves.toBeUndefined();
  });
});

describe("header-provided remaining is preferred over the local counter", () => {
  it("uses the provider's count even when the local counter disagrees wildly", async () => {
    // Local counter says 3 calls today; the provider says 450 of 500 are gone
    // (another process, another dyno, or a window we did not fully observe).
    // The provider wins, so bulk is refused despite the tiny local tally.
    wireRedis(
      { remaining: 50, limit: 500, localAtCapture: 3, capturedAt: "x" },
      3,
    );
    const bulk = await checkTikTokDownloadBudget("bulk");
    expect(bulk.fromHeaders).toBe(true);
    expect(bulk.spent).toBe(450);
    expect(bulk.allowed).toBe(false);
  });

  it("ages the snapshot by OUR OWN calls made since it was captured", async () => {
    // Snapshot said 100 remaining at local tally 10; we have since made 60
    // more calls (local tally 70) without a fresh header. Estimated spend is
    // 400 + 60 = 460, which is past the bulk ceiling but not the interactive one.
    wireRedis(
      { remaining: 100, limit: 500, localAtCapture: 10, capturedAt: "x" },
      70,
    );
    const check = await checkTikTokDownloadBudget("interactive");
    expect(check.spent).toBe(460);
    expect(check.allowed).toBe(true);
    expect((await checkTikTokDownloadBudget("bulk")).allowed).toBe(false);
  });

  it("clamps a UTC-day rollover instead of reading it as negative spend", async () => {
    // Day counter restarted at 0 while the snapshot still holds localAtCapture
    // 400. The delta must clamp to 0, not to -400.
    wireRedis(
      { remaining: 100, limit: 500, localAtCapture: 400, capturedAt: "x" },
      0,
    );
    expect((await checkTikTokDownloadBudget("bulk")).spent).toBe(400);
  });

  it("adopts a CHANGED limit from the headers rather than a hardcoded 500", async () => {
    wireRedis(
      { remaining: 200, limit: 1000, localAtCapture: 0, capturedAt: "x" },
      0,
    );
    const check = await checkTikTokDownloadBudget("interactive");
    expect(check.limit).toBe(1000);
    expect(check.spent).toBe(800);
    expect(check.allowed).toBe(true); // 800 < 1000
    expect((await checkTikTokDownloadBudget("bulk")).allowed).toBe(false); // 800 >= 800
  });

  it("falls back to the local counter, derated, when no snapshot is live", async () => {
    wireRedis(null, 249);
    const check = await checkTikTokDownloadBudget("interactive");
    expect(check.fromHeaders).toBe(false);
    // Half of the observed 500, because a UTC-day bucket is misaligned with
    // the provider's non-midnight window.
    expect(check.limit).toBe(OBSERVED_DOWNLOAD_LIMIT / 2);
    expect(check.allowed).toBe(true);

    wireRedis(null, 250);
    expect((await checkTikTokDownloadBudget("interactive")).allowed).toBe(false);
  });

  it("lets the ops env override win over both", async () => {
    process.env.RAPIDAPI_TIKTOK_DOWNLOAD_ENDPOINTS_LIMIT = "2000";
    wireRedis({ remaining: 0, limit: 500, localAtCapture: 0, capturedAt: "x" }, 0);
    const check = await checkTikTokDownloadBudget("interactive");
    expect(check.limit).toBe(2000);
    expect(check.allowed).toBe(true); // 500 spent of 2000
  });
});

describe("captureDownloadQuotaHeaders", () => {
  it("stores the snapshot with a TTL of the -reset header", async () => {
    wireRedis(null, 7);
    await captureDownloadQuotaHeaders({
      "x-ratelimit-download-endpoints-limit": "500",
      "x-ratelimit-download-endpoints-remaining": "461",
      "x-ratelimit-download-endpoints-reset": "53156",
    });

    const call = redisMock.set.mock.calls.find(
      (c: unknown[]) => c[0] === DOWNLOAD_QUOTA_SNAPSHOT_KEY,
    );
    expect(call).toBeDefined();
    expect(JSON.parse(call![1] as string)).toMatchObject({
      remaining: 461,
      limit: 500,
      localAtCapture: 7,
    });
    // TTL is the provider's own countdown, so the snapshot disappears exactly
    // when the window rolls — whatever that window's length turns out to be.
    expect(call![2]).toBe("EX");
    expect(call![3]).toBe(53156);
  });

  it("ignores a response with no download-quota headers", async () => {
    await captureDownloadQuotaHeaders({ "x-ratelimit-requests-remaining": "195961" });
    expect(
      redisMock.set.mock.calls.filter(
        (c: unknown[]) => c[0] === DOWNLOAD_QUOTA_SNAPSHOT_KEY,
      ),
    ).toHaveLength(0);
  });

  it("swallows a Redis failure", async () => {
    redisMock.get.mockRejectedValue(new Error("down"));
    await expect(
      captureDownloadQuotaHeaders({
        "x-ratelimit-download-endpoints-limit": "500",
        "x-ratelimit-download-endpoints-remaining": "1",
      }),
    ).resolves.toBeUndefined();
  });
});

describe("ensureTikTokDownloadBudget alerts", () => {
  it("throws the typed error and sends ONE WARN digest for bulk", async () => {
    wireRedis({ remaining: 100, limit: 500, localAtCapture: 0, capturedAt: "x" }, 0);

    await expect(ensureTikTokDownloadBudget("bulk")).rejects.toBeInstanceOf(
      TikTokDownloadBudgetExhaustedError,
    );
    // Alerting is fire-and-forget; let the microtask queue drain.
    await new Promise((r) => setTimeout(r, 0));

    expect(sendDigestMock).toHaveBeenCalledTimes(1);
    expect(sendCriticalAlertMock).not.toHaveBeenCalled();
    expect(sendDigestMock.mock.calls[0][0][0]).toMatchObject({
      severity: "WARN",
      source: "tiktok-download-budget",
      code: "download-quota-bulk-ceiling",
    });
  });

  it("sends a CRITICAL email for interactive exhaustion", async () => {
    wireRedis({ remaining: 0, limit: 500, localAtCapture: 0, capturedAt: "x" }, 0);

    await expect(
      ensureTikTokDownloadBudget("interactive"),
    ).rejects.toBeInstanceOf(TikTokDownloadBudgetExhaustedError);
    await new Promise((r) => setTimeout(r, 0));

    expect(sendCriticalAlertMock).toHaveBeenCalledTimes(1);
    expect(sendDigestMock).not.toHaveBeenCalled();
    expect(sendCriticalAlertMock.mock.calls[0][0]).toMatchObject({
      severity: "CRITICAL",
      code: "download-quota-exhausted",
    });
  });

  it("alerts ONCE per tier per day — the SET NX dedupe claim gates it", async () => {
    wireRedis({ remaining: 0, limit: 500, localAtCapture: 0, capturedAt: "x" }, 0);
    // First blocked request claims the dedupe key, later ones do not.
    redisMock.set.mockResolvedValueOnce("OK").mockResolvedValue(null);

    for (let i = 0; i < 4; i++) {
      await ensureTikTokDownloadBudget("interactive").catch(() => {});
    }
    await new Promise((r) => setTimeout(r, 0));

    expect(sendCriticalAlertMock).toHaveBeenCalledTimes(1);
    const dedupeKeys = redisMock.set.mock.calls
      .map((c: unknown[]) => c[0] as string)
      .filter((k) => k.startsWith("tiktok-download-budget:alert:"));
    expect(dedupeKeys).toHaveLength(4);
    expect(dedupeKeys[0]).toMatch(
      /^tiktok-download-budget:alert:interactive:\d{4}-\d{2}-\d{2}$/,
    );
    // NX + EX, so the claim expires with the day it guards.
    const first = redisMock.set.mock.calls.find((c: unknown[]) =>
      String(c[0]).startsWith("tiktok-download-budget:alert:"),
    );
    expect(first!.slice(2)).toEqual(["EX", 48 * 60 * 60, "NX"]);
  });

  it("resolves silently while the tier still has room", async () => {
    wireRedis({ remaining: 500, limit: 500, localAtCapture: 0, capturedAt: "x" }, 0);
    await expect(ensureTikTokDownloadBudget("bulk")).resolves.toBeUndefined();
    expect(sendDigestMock).not.toHaveBeenCalled();
    expect(sendCriticalAlertMock).not.toHaveBeenCalled();
  });
});
