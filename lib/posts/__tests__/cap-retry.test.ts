/**
 * Tests for lib/posts/cap-retry.ts — the TikTok cap auto-retry SCHEDULING
 * policy. The decisive properties: only a still-FAILED target is ever
 * scheduled, each schedule bumps `autoRetryCount`, and once the count reaches
 * MAX_CAP_AUTO_RETRIES we STOP (clear any stale schedule, never set a new one)
 * so a persistently-capped target can't auto-retry forever.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    postTarget: { findUnique: vi.fn(), update: vi.fn() },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import {
  scheduleCapRetryIfEligible,
  MAX_CAP_AUTO_RETRIES,
  CAP_RETRY_DELAY_MS,
} from "@/lib/posts/cap-retry";

const NOW = 1_700_000_000_000;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.postTarget.update.mockResolvedValue({});
});

describe("scheduleCapRetryIfEligible", () => {
  it("schedules the next attempt for a FAILED target under budget (+increments count)", async () => {
    mocks.prisma.postTarget.findUnique.mockResolvedValue({
      status: "FAILED",
      autoRetryCount: 0,
    });

    const res = await scheduleCapRetryIfEligible("t1", NOW);

    expect(res.scheduled).toBe(true);
    expect(res.nextAt).toEqual(new Date(NOW + CAP_RETRY_DELAY_MS));
    expect(mocks.prisma.postTarget.update).toHaveBeenCalledWith({
      where: { id: "t1" },
      data: {
        autoRetryAt: new Date(NOW + CAP_RETRY_DELAY_MS),
        autoRetryCount: { increment: 1 },
      },
    });
  });

  it("does NOT schedule a target that is no longer FAILED (e.g. it published)", async () => {
    mocks.prisma.postTarget.findUnique.mockResolvedValue({
      status: "PUBLISHED",
      autoRetryCount: 0,
    });

    const res = await scheduleCapRetryIfEligible("t1", NOW);

    expect(res.scheduled).toBe(false);
    expect(res.nextAt).toBeNull();
    expect(mocks.prisma.postTarget.update).not.toHaveBeenCalled();
  });

  it("does NOT schedule a missing target", async () => {
    mocks.prisma.postTarget.findUnique.mockResolvedValue(null);

    const res = await scheduleCapRetryIfEligible("gone", NOW);

    expect(res.scheduled).toBe(false);
    expect(mocks.prisma.postTarget.update).not.toHaveBeenCalled();
  });

  it("at the retry budget: gives up — clears autoRetryAt, schedules nothing", async () => {
    mocks.prisma.postTarget.findUnique.mockResolvedValue({
      status: "FAILED",
      autoRetryCount: MAX_CAP_AUTO_RETRIES,
    });

    const res = await scheduleCapRetryIfEligible("t1", NOW);

    expect(res.scheduled).toBe(false);
    expect(res.nextAt).toBeNull();
    // Stale schedule is cleared; count is NOT bumped further.
    expect(mocks.prisma.postTarget.update).toHaveBeenCalledWith({
      where: { id: "t1" },
      data: { autoRetryAt: null },
    });
  });

  it("walks the full budget: schedules at counts 0..MAX-1, then gives up at MAX", async () => {
    for (let count = 0; count < MAX_CAP_AUTO_RETRIES; count++) {
      mocks.prisma.postTarget.findUnique.mockResolvedValue({
        status: "FAILED",
        autoRetryCount: count,
      });
      const res = await scheduleCapRetryIfEligible("t1", NOW);
      expect(res.scheduled).toBe(true);
    }
    mocks.prisma.postTarget.findUnique.mockResolvedValue({
      status: "FAILED",
      autoRetryCount: MAX_CAP_AUTO_RETRIES,
    });
    const final = await scheduleCapRetryIfEligible("t1", NOW);
    expect(final.scheduled).toBe(false);
  });
});
