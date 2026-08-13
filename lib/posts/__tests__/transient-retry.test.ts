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
      findFirst: vi.fn(),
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
  providerSupportsAutoRetry,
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
  // Default: no prior exhaustion line exists → the give-up handler writes.
  mocks.prisma.postLog.findFirst.mockResolvedValue(null);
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
      connectedAccount: { provider: "POST_FOR_ME" },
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
      connectedAccount: { provider: "POST_FOR_ME" },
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
      connectedAccount: { provider: "POST_FOR_ME" },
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
      connectedAccount: { provider: "POST_FOR_ME" },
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
      connectedAccount: { provider: "POST_FOR_ME" },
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

// ─── #SEC-2 provider capability gate (double-publish safety) ──────────────────
//
// onProviderPostCreated (the ONLY writer of providerPostId) is called
// exclusively by POST_FOR_ME, so the providerPostId null-guard is structurally
// vacuous for the DIRECT providers. A META_DIRECT /media_publish that SUCCEEDS
// but whose HTTP response is lost lands the target FAILED with providerPostId
// null — "eligible" by the null-guard alone — and an auto-retry publishes a
// SECOND Reel. The scheduler must refuse to auto-schedule DIRECT providers.

describe("providerSupportsAutoRetry — capability allowlist", () => {
  it("only POST_FOR_ME is auto-retry-eligible", () => {
    expect(providerSupportsAutoRetry("POST_FOR_ME")).toBe(true);
  });

  it("DIRECT providers are NOT auto-retry-eligible", () => {
    expect(providerSupportsAutoRetry("META_DIRECT")).toBe(false);
    expect(providerSupportsAutoRetry("TIKTOK_DIRECT")).toBe(false);
    expect(providerSupportsAutoRetry("YOUTUBE_DIRECT")).toBe(false);
  });

  it("an unknown / absent provider is NOT auto-retry-eligible (fail closed)", () => {
    expect(providerSupportsAutoRetry("SOME_FUTURE_PROVIDER")).toBe(false);
    expect(providerSupportsAutoRetry(null)).toBe(false);
    expect(providerSupportsAutoRetry(undefined)).toBe(false);
  });
});

describe("scheduleTransientRetryIfEligible — DIRECT providers are never auto-scheduled", () => {
  for (const provider of ["META_DIRECT", "TIKTOK_DIRECT", "YOUTUBE_DIRECT"]) {
    it(`${provider}: transient FAILURE (no providerPostId) → NO retry, NO republish`, async () => {
      // Exactly the shape that WOULD be eligible for POST_FOR_ME: still FAILED,
      // budget remaining, no upstream id. The gate blocks it on provider alone.
      mocks.prisma.postTarget.findUnique.mockResolvedValue({
        status: "FAILED",
        autoRetryCount: 0,
        providerPostId: null,
        connectedAccount: { provider },
      });

      const res = await scheduleTransientRetryIfEligible("t1", NOW);

      // scheduled:false → no re-publish enqueued. exhausted:false → callers do
      // NOT fire the "we gave up" give-up handler (retries never engaged); the
      // target stays FAILED with the caller's ERROR log for a manual decision.
      expect(res).toEqual({ scheduled: false, nextAt: null, exhausted: false });
      expect(mocks.prisma.postTarget.update).not.toHaveBeenCalled();
    });
  }

  it("POST_FOR_ME with the SAME shape DOES schedule (control — proves the gate is provider-specific)", async () => {
    mocks.prisma.postTarget.findUnique.mockResolvedValue({
      status: "FAILED",
      autoRetryCount: 0,
      providerPostId: null,
      connectedAccount: { provider: "POST_FOR_ME" },
    });

    const res = await scheduleTransientRetryIfEligible("t1", NOW);

    expect(res.scheduled).toBe(true);
    expect(mocks.prisma.postTarget.update).toHaveBeenCalledWith({
      where: { id: "t1" },
      data: {
        autoRetryAt: new Date(NOW + TRANSIENT_RETRY_BASE_DELAY_MS),
        autoRetryCount: { increment: 1 },
      },
    });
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

describe("scheduleTransientRetryIfEligible — max is read from env at load", () => {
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

  // The budget is read ONCE at module load, so each case sets env then
  // re-imports to observe the runtime behavior under that budget. The prisma /
  // notification mocks are module-level vi.mock factories over the hoisted
  // `mocks` object, so they re-apply to the freshly imported module.
  async function loadModule(envValue: string) {
    process.env[ENV_KEY] = envValue;
    vi.resetModules();
    return import("@/lib/posts/transient-retry");
  }

  it("max=0 fully DISABLES: no schedule, no `exhausted`, and NO DB read at all", async () => {
    const mod = await loadModule("0");
    expect(mod.MAX_TRANSIENT_AUTO_RETRIES).toBe(0);

    // A target that WOULD be exhaustion-eligible under any max>0 (still FAILED,
    // no providerPostId). Under max=0 it must be a pure no-op — the feature
    // never engaged, so there is nothing to auto-retry AND nothing to give up
    // on. (findUnique is stubbed only to prove it is NEVER consulted.)
    mocks.prisma.postTarget.findUnique.mockResolvedValue({
      status: "FAILED",
      autoRetryCount: 0,
      providerPostId: null,
      connectedAccount: { provider: "POST_FOR_ME" },
    });

    const res = await mod.scheduleTransientRetryIfEligible("t1", NOW);

    // exhausted:false is EXACTLY what makes every caller skip
    // notifyTransientRetryExhausted → zero give-up notifications. scheduled:false
    // with no update → zero retry enqueues. Both absences asserted below.
    expect(res).toEqual({ scheduled: false, nextAt: null, exhausted: false });
    expect(mocks.prisma.postTarget.update).not.toHaveBeenCalled();
    expect(mocks.prisma.postTarget.findUnique).not.toHaveBeenCalled();
  });

  it("max=1 is unchanged: exactly one scheduled attempt, then `exhausted` (give-up allowed)", async () => {
    const mod = await loadModule("1");
    expect(mod.MAX_TRANSIENT_AUTO_RETRIES).toBe(1);

    // count=0 → budget remains → schedule the single allowed attempt.
    mocks.prisma.postTarget.findUnique.mockResolvedValueOnce({
      status: "FAILED",
      autoRetryCount: 0,
      providerPostId: null,
      connectedAccount: { provider: "POST_FOR_ME" },
    });
    const first = await mod.scheduleTransientRetryIfEligible("t1", NOW);
    expect(first.scheduled).toBe(true);
    expect(first.exhausted).toBe(false);
    expect(mocks.prisma.postTarget.update).toHaveBeenCalledWith({
      where: { id: "t1" },
      data: {
        autoRetryAt: expect.any(Date),
        autoRetryCount: { increment: 1 },
      },
    });

    // count=1 → budget spent → exhausted:true (the give-up IS legitimate here,
    // unlike max=0) and the stale autoRetryAt is cleared.
    mocks.prisma.postTarget.findUnique.mockResolvedValueOnce({
      status: "FAILED",
      autoRetryCount: 1,
      providerPostId: null,
      connectedAccount: { provider: "POST_FOR_ME" },
    });
    const second = await mod.scheduleTransientRetryIfEligible("t1", NOW);
    expect(second).toEqual({ scheduled: false, nextAt: null, exhausted: true });
    expect(mocks.prisma.postTarget.update).toHaveBeenCalledWith({
      where: { id: "t1" },
      data: { autoRetryAt: null },
    });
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
          /INSTAGRAM @alice.*Automatic retries are exhausted/i,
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

  describe("Activity-Log dedupe — one WARN per exhaustion EPISODE, not per attempt", () => {
    it("3 exhausted retries with NO publish between them → exactly ONE WARN row", async () => {
      // First give-up finds no prior line → writes. The next two find the line
      // already there and (publishedAt null → never republished) skip it. The
      // inbox notification still fires each time (it is deduped internally).
      const t0 = new Date(NOW);
      mocks.prisma.postLog.findFirst
        .mockResolvedValueOnce(null) // attempt 1: no prior exhaustion → write
        .mockResolvedValue({ createdAt: t0 }); // attempts 2,3: line exists
      // Target never republished since the first exhaustion → same episode.
      mocks.prisma.postTarget.findUnique.mockResolvedValue({ publishedAt: null });

      await notifyTransientRetryExhausted(params);
      await notifyTransientRetryExhausted(params);
      await notifyTransientRetryExhausted(params);

      expect(mocks.prisma.postLog.create).toHaveBeenCalledTimes(1);
      // The probe scopes to THIS target's exact WARN copy, newest-first.
      expect(mocks.prisma.postLog.findFirst).toHaveBeenCalledWith({
        where: {
          scheduledPostId: "sp_1",
          level: "WARN",
          message: expect.stringMatching(
            /INSTAGRAM @alice.*Automatic retries are exhausted/,
          ),
        },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      });
      // Give-up notification fired on every call (its own dedupe handles spam).
      expect(mocks.notifyPublishAutoRetryGaveUp).toHaveBeenCalledTimes(3);
    });

    it("a NEW episode — a publish AFTER the last exhaustion, then a fresh failure — DOES write a second row", async () => {
      const lastExhaustionAt = new Date(NOW);
      mocks.prisma.postLog.findFirst.mockResolvedValue({
        createdAt: lastExhaustionAt,
      });
      // The target went live AFTER that exhaustion (publishedAt > it), then
      // failed transiently again → a genuinely new outage → log it again.
      mocks.prisma.postTarget.findUnique.mockResolvedValue({
        publishedAt: new Date(NOW + 60_000),
      });

      await notifyTransientRetryExhausted(params);

      expect(mocks.prisma.postLog.create).toHaveBeenCalledTimes(1);
    });

    it("does NOT write when the only publish predates the last exhaustion (still the same episode)", async () => {
      mocks.prisma.postLog.findFirst.mockResolvedValue({
        createdAt: new Date(NOW),
      });
      // publishedAt is OLDER than the last exhaustion → no republish since →
      // same episode → suppress the duplicate line.
      mocks.prisma.postTarget.findUnique.mockResolvedValue({
        publishedAt: new Date(NOW - 60_000),
      });

      await notifyTransientRetryExhausted(params);

      expect(mocks.prisma.postLog.create).not.toHaveBeenCalled();
      // The inbox give-up still fires — only the Activity-Log write is skipped.
      expect(mocks.notifyPublishAutoRetryGaveUp).toHaveBeenCalledTimes(1);
    });

    it("BEST-EFFORT: a failing dedupe probe falls through and WRITES (never a silent give-up)", async () => {
      mocks.prisma.postLog.findFirst.mockRejectedValueOnce(new Error("db down"));

      await notifyTransientRetryExhausted(params);

      // Probe threw → treated as "no prior line" → the WARN is still written.
      expect(mocks.prisma.postLog.create).toHaveBeenCalledTimes(1);
    });
  });
});
