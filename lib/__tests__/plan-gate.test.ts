import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: {
      findUnique: vi.fn(),
    },
    scheduledPost: {
      count: vi.fn(),
    },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/stripe", () => ({
  planForPriceId: vi.fn(),
  stripe: { subscriptions: { cancel: vi.fn(), list: vi.fn() } },
}));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(),
}));

import { canCreatePost } from "@/lib/plan";

describe("canCreatePost daily plan gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-28T15:30:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * ⛳ FIXTURE MOVED TO A COACHING SEAT (2026-09-05, lane L-credits-plans-billing).
   * `canCreatePost` now carries the same `needsFreePlanUpgrade` wall the UI does,
   * so a plain FREE creator is refused before any daily meter is read — V2 retired
   * the free plan. `isCoachingAccount` is the one FREE cohort that is still exempt
   * (an org-side seat, never a creator subscription), so it is the fixture that
   * still reaches the daily quota this case is actually about. The NUMBERS under
   * test (PLAN_LIMITS.free.postsPerDay = 3) are unchanged.
   */
  it("allows a coaching seat's first 3 posts today and blocks the 4th", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "FREE",
      trialEndsAt: null,
      isCoachingAccount: true,
    });
    prismaMock.scheduledPost.count
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(3);

    await expect(canCreatePost("u1")).resolves.toEqual({ allowed: true });
    await expect(canCreatePost("u1")).resolves.toEqual({ allowed: true });
    await expect(canCreatePost("u1")).resolves.toEqual({ allowed: true });

    const fourth = await canCreatePost("u1");
    expect(fourth.allowed).toBe(false);
    if (!fourth.allowed) {
      expect(fourth.reason).toContain("Daily post limit reached (3/3)");
    }
  });

  it("blocks a pro user's 11th post today", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "PRO",
      trialEndsAt: null,
    });
    // ⬅️ 2026-10-21: PRO's daily cap is the pre-V2 10 again (owner: "Old plans exactly").
    prismaMock.scheduledPost.count.mockResolvedValue(10);

    const result = await canCreatePost("u1");

    expect(result.allowed).toBe(false);
    if (!result.allowed) {
      expect(result.reason).toContain("Daily post limit reached (10/10)");
    }
  });

  it("blocks a max user's post past the daily cap", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: null,
    });
    // ⬅️ 2026-10-21: MAX's daily cap is the pre-V2 40 again (owner: "Old plans exactly").
    prismaMock.scheduledPost.count.mockResolvedValue(40);

    const result = await canCreatePost("u1");

    expect(result.allowed).toBe(false);
    if (!result.allowed) {
      expect(result.reason).toContain("Daily post limit reached (40/40)");
    }
  });

  it("excludes drafts from the daily limit query", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "FREE",
      trialEndsAt: null,
      isCoachingAccount: true,
    });
    prismaMock.scheduledPost.count.mockResolvedValue(2);

    await expect(canCreatePost("u1")).resolves.toEqual({ allowed: true });

    expect(prismaMock.scheduledPost.count).toHaveBeenCalledWith({
      where: {
        userId: "u1",
        videoId: { not: null },
        createdAt: {
          gte: new Date("2026-05-28T00:00:00.000Z"),
          lt: new Date("2026-05-29T00:00:00.000Z"),
        },
      },
    });
  });

  it("counts future-scheduled posts if they were created in today's UTC window", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "FREE",
      trialEndsAt: null,
      isCoachingAccount: true,
    });
    prismaMock.scheduledPost.count.mockResolvedValue(3);

    const result = await canCreatePost("u1");

    expect(result.allowed).toBe(false);
    expect(prismaMock.scheduledPost.count).toHaveBeenCalledWith({
      where: {
        userId: "u1",
        videoId: { not: null },
        createdAt: {
          gte: new Date("2026-05-28T00:00:00.000Z"),
          lt: new Date("2026-05-29T00:00:00.000Z"),
        },
      },
    });
  });
});
