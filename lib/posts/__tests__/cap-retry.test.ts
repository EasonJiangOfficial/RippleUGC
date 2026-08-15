/**
 * Tests for lib/posts/cap-retry.ts — the TikTok cap auto-retry SCHEDULING
 * policy.
 *
 * The decisive properties, after the 2026-08-15 correction of what
 * `reached_active_user_cap` actually is (an APP-WIDE distinct-creator quota,
 * not a per-creator 24h window):
 *   - the FIRST re-attempt is MINUTES away, not a day
 *   - waits BACK OFF (doubling) and never exceed the named ceiling
 *   - only a still-FAILED target is ever scheduled
 *   - the attempt budget is BOUNDED and, once spent, the target is left FAILED
 *     with `autoRetryAt` CLEARED (nothing may keep claiming a retry is coming)
 *   - two overlapping ticks queue ONE retry, not two
 *   - the terminal copy says RIPPLE has to act, and neither message promises a
 *     reset time
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    postTarget: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    postLog: { findFirst: vi.fn(), create: vi.fn() },
  },
  notifyCapRetryGaveUp: vi.fn(async () => ({ ok: true })),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/notification-service", () => ({
  notifyCapRetryGaveUp: mocks.notifyCapRetryGaveUp,
}));

import {
  scheduleCapRetryIfEligible,
  notifyCapRetryExhausted,
  capRetryDelayMs,
  capRetryPendingMessage,
  capRetryExhaustedMessage,
  MAX_CAP_AUTO_RETRIES,
  CAP_RETRY_BASE_DELAY_MS,
  CAP_RETRY_MAX_DELAY_MS,
} from "@/lib/posts/cap-retry";

const NOW = 1_700_000_000_000;
const MINUTE = 60_000;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.postTarget.update.mockResolvedValue({});
  mocks.prisma.postTarget.updateMany.mockResolvedValue({ count: 1 });
  mocks.prisma.postLog.findFirst.mockResolvedValue(null);
  mocks.prisma.postLog.create.mockResolvedValue({});
});

describe("cap retry cadence", () => {
  it("retries in MINUTES, not a day — the first attempt is <=15 min out", () => {
    expect(capRetryDelayMs(0)).toBeLessThanOrEqual(15 * MINUTE);
    expect(capRetryDelayMs(0)).toBe(CAP_RETRY_BASE_DELAY_MS);
    expect(CAP_RETRY_BASE_DELAY_MS).toBeLessThan(60 * MINUTE);
  });

  it("backs off — each attempt waits longer than the last, up to the ceiling", () => {
    expect(capRetryDelayMs(1)).toBe(CAP_RETRY_BASE_DELAY_MS * 2);
    expect(capRetryDelayMs(2)).toBe(CAP_RETRY_BASE_DELAY_MS * 4);
    expect(capRetryDelayMs(3)).toBeGreaterThan(capRetryDelayMs(2));
    // Never an unbounded wait, and never back to "one attempt a day".
    expect(capRetryDelayMs(99)).toBe(CAP_RETRY_MAX_DELAY_MS);
    expect(CAP_RETRY_MAX_DELAY_MS).toBeLessThan(24 * 60 * MINUTE);
  });

  it("the ceiling on attempts is a bounded named constant", () => {
    expect(MAX_CAP_AUTO_RETRIES).toBeGreaterThan(0);
    expect(MAX_CAP_AUTO_RETRIES).toBeLessThanOrEqual(10);
  });

  it("the whole bounded run stays well under a day of retrying", () => {
    let total = 0;
    for (let n = 0; n < MAX_CAP_AUTO_RETRIES; n++) total += capRetryDelayMs(n);
    expect(total).toBeLessThan(24 * 60 * MINUTE);
  });
});

describe("scheduleCapRetryIfEligible", () => {
  it("schedules the next attempt for a FAILED target under budget (+increments count)", async () => {
    mocks.prisma.postTarget.findUnique.mockResolvedValue({
      status: "FAILED",
      autoRetryCount: 0,
      autoRetryAt: null,
    });

    const res = await scheduleCapRetryIfEligible("t1", NOW);

    expect(res.scheduled).toBe(true);
    expect(res.exhausted).toBe(false);
    expect(res.nextAt).toEqual(new Date(NOW + CAP_RETRY_BASE_DELAY_MS));
    const call = mocks.prisma.postTarget.updateMany.mock.calls[0][0];
    expect(call.data).toEqual({
      autoRetryAt: new Date(NOW + CAP_RETRY_BASE_DELAY_MS),
      autoRetryCount: { increment: 1 },
    });
  });

  it("uses the BACKED-OFF delay once attempts have already been made", async () => {
    mocks.prisma.postTarget.findUnique.mockResolvedValue({
      status: "FAILED",
      autoRetryCount: 2,
      autoRetryAt: null,
    });

    const res = await scheduleCapRetryIfEligible("t1", NOW);

    expect(res.nextAt).toEqual(new Date(NOW + capRetryDelayMs(2)));
  });

  it("does NOT schedule a target that is no longer FAILED (e.g. it published)", async () => {
    mocks.prisma.postTarget.findUnique.mockResolvedValue({
      status: "PUBLISHED",
      autoRetryCount: 0,
      autoRetryAt: null,
    });

    const res = await scheduleCapRetryIfEligible("t1", NOW);

    expect(res).toEqual({ scheduled: false, nextAt: null, exhausted: false });
    expect(mocks.prisma.postTarget.updateMany).not.toHaveBeenCalled();
    expect(mocks.prisma.postTarget.update).not.toHaveBeenCalled();
  });

  it("does NOT schedule a missing target", async () => {
    mocks.prisma.postTarget.findUnique.mockResolvedValue(null);

    const res = await scheduleCapRetryIfEligible("gone", NOW);

    expect(res.scheduled).toBe(false);
    expect(mocks.prisma.postTarget.updateMany).not.toHaveBeenCalled();
  });

  it("IDEMPOTENT: a target that already has a pending retry is not queued twice", async () => {
    const pending = new Date(NOW + 3 * MINUTE);
    mocks.prisma.postTarget.findUnique.mockResolvedValue({
      status: "FAILED",
      autoRetryCount: 1,
      autoRetryAt: pending,
    });

    const res = await scheduleCapRetryIfEligible("t1", NOW);

    expect(res.scheduled).toBe(false);
    expect(res.nextAt).toEqual(pending);
    // No second write at all — the budget is not double-spent either.
    expect(mocks.prisma.postTarget.updateMany).not.toHaveBeenCalled();
  });

  it("IDEMPOTENT: overlapping ticks that read the same row queue ONE retry — the loser writes nothing", async () => {
    mocks.prisma.postTarget.findUnique.mockResolvedValue({
      status: "FAILED",
      autoRetryCount: 0,
      autoRetryAt: null,
    });
    // Winner claims the row; the loser's conditional updateMany matches nothing
    // because the winner already wrote a FUTURE autoRetryAt.
    mocks.prisma.postTarget.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });

    const [a, b] = await Promise.all([
      scheduleCapRetryIfEligible("t1", NOW),
      scheduleCapRetryIfEligible("t1", NOW),
    ]);

    expect([a.scheduled, b.scheduled].filter(Boolean)).toHaveLength(1);
  });

  it("the conditional write refuses a row that already has a FUTURE autoRetryAt", async () => {
    mocks.prisma.postTarget.findUnique.mockResolvedValue({
      status: "FAILED",
      autoRetryCount: 0,
      autoRetryAt: null,
    });

    await scheduleCapRetryIfEligible("t1", NOW);

    const where = mocks.prisma.postTarget.updateMany.mock.calls[0][0].where;
    expect(where.status).toBe("FAILED");
    expect(where.autoRetryCount).toEqual({ lt: MAX_CAP_AUTO_RETRIES });
    expect(where.OR).toEqual([
      { autoRetryAt: null },
      { autoRetryAt: { lte: new Date(NOW) } },
    ]);
  });

  it("at the retry budget: gives up — clears autoRetryAt, schedules nothing, reports exhausted", async () => {
    mocks.prisma.postTarget.findUnique.mockResolvedValue({
      status: "FAILED",
      autoRetryCount: MAX_CAP_AUTO_RETRIES,
      autoRetryAt: new Date(NOW + MINUTE),
    });

    const res = await scheduleCapRetryIfEligible("t1", NOW);

    expect(res).toEqual({ scheduled: false, nextAt: null, exhausted: true });
    // Nothing may keep claiming a retry is coming.
    expect(mocks.prisma.postTarget.update).toHaveBeenCalledWith({
      where: { id: "t1" },
      data: { autoRetryAt: null },
    });
    expect(mocks.prisma.postTarget.updateMany).not.toHaveBeenCalled();
  });

  it("walks the full budget: schedules at counts 0..MAX-1, then gives up at MAX", async () => {
    for (let count = 0; count < MAX_CAP_AUTO_RETRIES; count++) {
      mocks.prisma.postTarget.findUnique.mockResolvedValue({
        status: "FAILED",
        autoRetryCount: count,
        autoRetryAt: null,
      });
      const res = await scheduleCapRetryIfEligible("t1", NOW);
      expect(res.scheduled).toBe(true);
    }
    mocks.prisma.postTarget.findUnique.mockResolvedValue({
      status: "FAILED",
      autoRetryCount: MAX_CAP_AUTO_RETRIES,
      autoRetryAt: null,
    });
    const final = await scheduleCapRetryIfEligible("t1", NOW);
    expect(final.scheduled).toBe(false);
    expect(final.exhausted).toBe(true);
  });
});

describe("cap retry copy", () => {
  it("the pending line names the APP-WIDE cap, blames neither account nor video, and promises no reset", () => {
    const msg = capRetryPendingMessage(
      "TIKTOK @creator",
      new Date(NOW + 5 * MINUTE),
      NOW,
    );
    expect(msg).toMatch(/how many creators can post through Ripple/i);
    expect(msg).toMatch(/not a limit on this account/i);
    expect(msg).toMatch(/~5 min/);
    expect(msg).not.toMatch(/resets/i);
    expect(msg).not.toMatch(/~24h/i);
    expect(msg).not.toMatch(/daily posting limit/i);
  });

  it("the terminal line says automatic retries STOPPED and that RIPPLE must act", () => {
    const msg = capRetryExhaustedMessage("TIKTOK @creator");
    expect(msg).toMatch(/Automatic retries have stopped/i);
    expect(msg).toMatch(/Ripple has to raise it with TikTok/i);
    expect(msg).not.toMatch(/resets/i);
    expect(msg).not.toMatch(/try again later/i);
  });
});

describe("notifyCapRetryExhausted", () => {
  it("writes the WARN terminal line and notifies once", async () => {
    await notifyCapRetryExhausted({
      userId: "u1",
      postId: "sp1",
      targetId: "t1",
      label: "TIKTOK @creator",
    });

    expect(mocks.prisma.postLog.create).toHaveBeenCalledTimes(1);
    const written = mocks.prisma.postLog.create.mock.calls[0][0].data;
    expect(written.level).toBe("WARN");
    expect(written.message).toBe(capRetryExhaustedMessage("TIKTOK @creator"));
    expect(mocks.notifyCapRetryGaveUp).toHaveBeenCalledWith({
      userId: "u1",
      postId: "sp1",
      targetId: "t1",
    });
  });

  it("does NOT duplicate the WARN line when it is already in the log", async () => {
    mocks.prisma.postLog.findFirst.mockResolvedValue({ id: "log1" });

    await notifyCapRetryExhausted({
      userId: "u1",
      postId: "sp1",
      targetId: "t1",
      label: "TIKTOK @creator",
    });

    expect(mocks.prisma.postLog.create).not.toHaveBeenCalled();
    // The notification is still fired — it is deduped by key downstream.
    expect(mocks.notifyCapRetryGaveUp).toHaveBeenCalledTimes(1);
  });
});
