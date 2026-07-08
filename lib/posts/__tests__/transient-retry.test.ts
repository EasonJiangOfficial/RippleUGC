/**
 * Tests for lib/posts/transient-retry.ts — the scheduling policy that
 * auto-retries targets FAILED with a TRANSIENT provider error (5xx/network).
 *
 * Decisive properties:
 *   - CLASSIFICATION: only axios 429/5xx/network errors are transient; every
 *     other 4xx (validation/auth/token) and every non-axios error is NOT —
 *     those must never be auto-retried.
 *   - DOUBLE-POST GUARD: a target with a providerPostId is NEVER scheduled
 *     (PFM may hold a live post for it; only the manual path may adopt it).
 *   - BUDGET: at most MAX_TRANSIENT_AUTO_RETRIES automatic attempts; on
 *     exhaustion the stale autoRetryAt is cleared and `exhausted` reported
 *     exactly so the caller can alert once.
 *   - ESCALATION: 10m → 20m → 40m spacing so the attempts survive a
 *     multi-minute provider outage instead of burning out in seconds.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    postTarget: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    postLog: {
      create: vi.fn(),
    },
  },
  notifyPublishAutoRetryGaveUp: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/notification-service", () => ({
  notifyPublishAutoRetryGaveUp: (...a: unknown[]) =>
    mocks.notifyPublishAutoRetryGaveUp(...a),
}));

import {
  isTransientPublishError,
  scheduleTransientRetryIfEligible,
  notifyTransientRetryExhausted,
  transientRetryDelayMs,
  MAX_TRANSIENT_AUTO_RETRIES,
  TRANSIENT_RETRY_BASE_DELAY_MS,
  TRANSIENT_RETRY_MAX_DELAY_MS,
} from "@/lib/posts/transient-retry";

const NOW = 1_700_000_000_000;

/** Shape axios errors the way the real PFM client surfaces them. */
function axiosError(status?: number, code?: string) {
  return Object.assign(new Error(status ? `HTTP ${status}` : code ?? "net"), {
    isAxiosError: true,
    name: "AxiosError",
    ...(status !== undefined
      ? { response: { status, headers: {}, data: {} } }
      : {}),
    ...(code ? { code } : {}),
    toJSON: () => ({}),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.postTarget.update.mockResolvedValue({});
  mocks.prisma.postLog.create.mockResolvedValue({});
  mocks.notifyPublishAutoRetryGaveUp.mockResolvedValue({ ok: true });
});

describe("isTransientPublishError — classification", () => {
  it("treats a provider 502 (the frontline bad_gateway incident) as transient", () => {
    expect(isTransientPublishError(axiosError(502))).toBe(true);
  });

  it("treats 500/503 and network-layer errors as transient", () => {
    expect(isTransientPublishError(axiosError(500))).toBe(true);
    expect(isTransientPublishError(axiosError(503))).toBe(true);
    expect(isTransientPublishError(axiosError(undefined, "ECONNRESET"))).toBe(
      true,
    );
    expect(isTransientPublishError(axiosError(undefined, "ETIMEDOUT"))).toBe(
      true,
    );
  });

  it("treats a 429 as transient (rate limit clears on its own)", () => {
    expect(isTransientPublishError(axiosError(429))).toBe(true);
  });

  it("NEVER treats a non-429 4xx as transient (validation / auth / token)", () => {
    expect(isTransientPublishError(axiosError(400))).toBe(false);
    expect(isTransientPublishError(axiosError(401))).toBe(false);
    expect(isTransientPublishError(axiosError(403))).toBe(false);
    expect(isTransientPublishError(axiosError(404))).toBe(false);
    expect(isTransientPublishError(axiosError(422))).toBe(false);
  });

  it("NEVER treats a non-axios error as transient (our invariants, content rejections)", () => {
    expect(isTransientPublishError(new Error("publish returned no post ID"))).toBe(
      false,
    );
    expect(isTransientPublishError("string error")).toBe(false);
    expect(isTransientPublishError(null)).toBe(false);
  });
});

describe("transientRetryDelayMs — escalation", () => {
  it("doubles per already-scheduled retry: 10m → 20m → 40m", () => {
    expect(transientRetryDelayMs(0)).toBe(TRANSIENT_RETRY_BASE_DELAY_MS);
    expect(transientRetryDelayMs(1)).toBe(TRANSIENT_RETRY_BASE_DELAY_MS * 2);
    expect(transientRetryDelayMs(2)).toBe(TRANSIENT_RETRY_BASE_DELAY_MS * 4);
  });

  it("caps at TRANSIENT_RETRY_MAX_DELAY_MS", () => {
    expect(transientRetryDelayMs(10)).toBe(TRANSIENT_RETRY_MAX_DELAY_MS);
  });
});

describe("scheduleTransientRetryIfEligible", () => {
  it("schedules the first retry base-delay out and increments the budget counter", async () => {
    mocks.prisma.postTarget.findUnique.mockResolvedValue({
      status: "FAILED",
      autoRetryCount: 0,
      providerPostId: null,
    });

    const res = await scheduleTransientRetryIfEligible("t1", NOW);

    expect(res).toEqual({
      scheduled: true,
      nextAt: new Date(NOW + TRANSIENT_RETRY_BASE_DELAY_MS),
      exhausted: false,
    });
    expect(mocks.prisma.postTarget.update).toHaveBeenCalledWith({
      where: { id: "t1" },
      data: {
        autoRetryAt: new Date(NOW + TRANSIENT_RETRY_BASE_DELAY_MS),
        autoRetryCount: { increment: 1 },
      },
    });
  });

  it("escalates spacing on later attempts (2nd retry waits 2× base)", async () => {
    mocks.prisma.postTarget.findUnique.mockResolvedValue({
      status: "FAILED",
      autoRetryCount: 1,
      providerPostId: null,
    });

    const res = await scheduleTransientRetryIfEligible("t1", NOW);

    expect(res.scheduled).toBe(true);
    expect(res.nextAt).toEqual(
      new Date(NOW + TRANSIENT_RETRY_BASE_DELAY_MS * 2),
    );
  });

  it("DOUBLE-POST GUARD: never schedules a target that has a providerPostId", async () => {
    mocks.prisma.postTarget.findUnique.mockResolvedValue({
      status: "FAILED",
      autoRetryCount: 0,
      providerPostId: "pfm_post_1",
    });

    const res = await scheduleTransientRetryIfEligible("t1", NOW);

    expect(res).toEqual({ scheduled: false, nextAt: null, exhausted: false });
    expect(mocks.prisma.postTarget.update).not.toHaveBeenCalled();
  });

  it("never resurrects a target that is no longer FAILED", async () => {
    for (const status of ["PUBLISHED", "PUBLISHING", "CANCELLED", "SCHEDULED"]) {
      mocks.prisma.postTarget.findUnique.mockResolvedValue({
        status,
        autoRetryCount: 0,
        providerPostId: null,
      });
      const res = await scheduleTransientRetryIfEligible("t1", NOW);
      expect(res.scheduled).toBe(false);
      expect(res.exhausted).toBe(false);
    }
    expect(mocks.prisma.postTarget.update).not.toHaveBeenCalled();
  });

  it("no-ops on an unknown target", async () => {
    mocks.prisma.postTarget.findUnique.mockResolvedValue(null);

    const res = await scheduleTransientRetryIfEligible("missing", NOW);

    expect(res).toEqual({ scheduled: false, nextAt: null, exhausted: false });
    expect(mocks.prisma.postTarget.update).not.toHaveBeenCalled();
  });

  it("BUDGET: reports exhausted (and clears any stale autoRetryAt) once the cap is spent", async () => {
    mocks.prisma.postTarget.findUnique.mockResolvedValue({
      status: "FAILED",
      autoRetryCount: MAX_TRANSIENT_AUTO_RETRIES,
      providerPostId: null,
    });

    const res = await scheduleTransientRetryIfEligible("t1", NOW);

    expect(res).toEqual({ scheduled: false, nextAt: null, exhausted: true });
    // Clears the stale schedule so the sweep can't loop on it forever.
    expect(mocks.prisma.postTarget.update).toHaveBeenCalledWith({
      where: { id: "t1" },
      data: { autoRetryAt: null },
    });
  });

  it("BUDGET: total scheduled attempts across repeated failures never exceed the cap", async () => {
    // Simulate the real loop: each failure re-invokes the scheduler with the
    // incremented count the previous call wrote.
    let count = 0;
    mocks.prisma.postTarget.findUnique.mockImplementation(async () => ({
      status: "FAILED",
      autoRetryCount: count,
      providerPostId: null,
    }));
    mocks.prisma.postTarget.update.mockImplementation(async ({ data }: any) => {
      if (data.autoRetryCount?.increment) count += data.autoRetryCount.increment;
      return {};
    });

    let scheduled = 0;
    for (let i = 0; i < MAX_TRANSIENT_AUTO_RETRIES + 3; i++) {
      const res = await scheduleTransientRetryIfEligible("t1", NOW);
      if (res.scheduled) scheduled++;
    }

    expect(scheduled).toBe(MAX_TRANSIENT_AUTO_RETRIES);
  });
});

describe("MAX_TRANSIENT_AUTO_RETRIES — env clamp [0, 3]", () => {
  const ENV_KEY = "PUBLISH_TRANSIENT_MAX_AUTO_RETRIES";
  let saved: string | undefined;

  beforeEach(() => {
    saved = process.env[ENV_KEY];
  });

  afterEach(() => {
    if (saved === undefined) delete process.env[ENV_KEY];
    else process.env[ENV_KEY] = saved;
    vi.resetModules();
  });

  // The budget is read ONCE via an IIFE at module load, so each case re-imports
  // the module under a fresh env to observe the clamp.
  async function loadMax(envValue: string | undefined): Promise<number> {
    if (envValue === undefined) delete process.env[ENV_KEY];
    else process.env[ENV_KEY] = envValue;
    vi.resetModules();
    const mod = await import("@/lib/posts/transient-retry");
    return mod.MAX_TRANSIENT_AUTO_RETRIES;
  }

  it("clamps an over-generous override DOWN to the hard ceiling of 3 (env=99 → 3)", async () => {
    expect(await loadMax("99")).toBe(3);
  });

  it("caps at 3 exactly (env=3 → 3, env=4 → 3)", async () => {
    expect(await loadMax("3")).toBe(3);
    expect(await loadMax("4")).toBe(3);
  });

  it("honors a lower-but-valid override (env=2 → 2, env=1 → 1)", async () => {
    expect(await loadMax("2")).toBe(2);
    expect(await loadMax("1")).toBe(1);
  });

  it("allows 0 to fully DISABLE the automatic retry (env=0 → 0)", async () => {
    expect(await loadMax("0")).toBe(0);
  });

  it("falls back to the default ceiling of 3 for a negative / non-integer / junk value", async () => {
    expect(await loadMax("-1")).toBe(3); // floor is 0 → negative is invalid
    expect(await loadMax("2.5")).toBe(3); // non-integer → invalid
    expect(await loadMax("abc")).toBe(3); // NaN → invalid
    expect(await loadMax(undefined)).toBe(3); // unset → default
  });
});

describe("notifyTransientRetryExhausted — shared give-up handler", () => {
  const params = {
    userId: "user-1",
    postId: "sp_1",
    targetId: "pt_1",
    label: "INSTAGRAM @alice",
  };

  it("writes the WARN Activity-Log line AND fires the give-up notification exactly once", async () => {
    await notifyTransientRetryExhausted(params);

    expect(mocks.prisma.postLog.create).toHaveBeenCalledTimes(1);
    expect(mocks.prisma.postLog.create).toHaveBeenCalledWith({
      data: {
        scheduledPostId: "sp_1",
        level: "WARN",
        message: expect.stringMatching(
          /INSTAGRAM @alice.*automatic retries are exhausted/i,
        ),
      },
    });

    expect(mocks.notifyPublishAutoRetryGaveUp).toHaveBeenCalledTimes(1);
    // The notification carries ONLY the dedupe-relevant fields — the per-target
    // dedupeKey lives inside notifyPublishAutoRetryGaveUp, so a re-hit can't
    // spam the inbox.
    expect(mocks.notifyPublishAutoRetryGaveUp).toHaveBeenCalledWith({
      userId: "user-1",
      postId: "sp_1",
      targetId: "pt_1",
    });
  });

  it("is BEST-EFFORT: a postLog failure never blocks the notification, and neither throws", async () => {
    mocks.prisma.postLog.create.mockRejectedValueOnce(new Error("db down"));

    await expect(notifyTransientRetryExhausted(params)).resolves.toBeUndefined();
    // The log failed, but the creator still got told once.
    expect(mocks.notifyPublishAutoRetryGaveUp).toHaveBeenCalledTimes(1);
  });

  it("is BEST-EFFORT: a notification failure is swallowed (never throws into the caller)", async () => {
    mocks.notifyPublishAutoRetryGaveUp.mockRejectedValueOnce(
      new Error("notify down"),
    );

    await expect(notifyTransientRetryExhausted(params)).resolves.toBeUndefined();
    expect(mocks.prisma.postLog.create).toHaveBeenCalledTimes(1);
  });
});
