import { describe, it, expect, vi, beforeEach } from "vitest";

const mockUserFindUnique = vi.fn();
const mockScheduledPostCount = vi.fn();
const mockEngagementSessionCount = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...args: unknown[]) => mockUserFindUnique(...args),
    },
    scheduledPost: {
      count: (...args: unknown[]) => mockScheduledPostCount(...args),
    },
    engagementSession: {
      count: (...args: unknown[]) => mockEngagementSessionCount(...args),
    },
  },
}));

vi.mock("@/lib/stripe", () => ({
  planForPriceId: vi.fn(),
  stripe: { subscriptions: { cancel: vi.fn(), list: vi.fn() } },
}));

import { canCreatePost } from "@/lib/plan";

describe("plan quota billing-critical behavior", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("counts only non-draft ScheduledPost rows against the daily post quota", async () => {
    mockUserFindUnique.mockResolvedValue({
      // ⛳ A COACHING SEAT: the one FREE cohort `canCreatePost`'s V2 free-plan wall
      // still exempts, so this case keeps reaching the daily quota it is about.
      // See lib/__tests__/plan-gate.test.ts for the full note.
      plan: "FREE",
      trialEndsAt: null,
      isCoachingAccount: true,
    });
    mockScheduledPostCount.mockResolvedValue(2);

    const result = await canCreatePost("u1");

    expect(result.allowed).toBe(true);
    expect(mockScheduledPostCount).toHaveBeenCalledWith({
      where: expect.objectContaining({
        userId: "u1",
        videoId: { not: null },
      }),
    });
  });

  it("blocks post creation when non-draft posts reach the plan limit", async () => {
    mockUserFindUnique.mockResolvedValue({
      // ⛳ A COACHING SEAT: the one FREE cohort `canCreatePost`'s V2 free-plan wall
      // still exempts, so this case keeps reaching the daily quota it is about.
      // See lib/__tests__/plan-gate.test.ts for the full note.
      plan: "FREE",
      trialEndsAt: null,
      isCoachingAccount: true,
    });
    mockScheduledPostCount.mockResolvedValue(3);

    const result = await canCreatePost("u1");

    expect(result.allowed).toBe(false);
    if (!result.allowed) {
      expect(result.reason).toContain("Daily post limit reached (3/3)");
    }
  });

  /*
   * TOMBSTONE (2026-08-08): two cases lived here — "counts daily warmup sessions
   * through EngagementSession, not enabled accounts" and "blocks warmup session
   * creation at the daily session cap". Both drove `canCreateWarmupSession`,
   * which read `PLAN_LIMITS[plan].warmupsPerDay` against a live
   * `EngagementSession` COUNT. The function and its only route caller
   * (POST /api/accounts/[id]/auto-warmup) went with the in-app warmup product.
   *
   * The `engagementSession.count` mock above is deliberately KEPT: the
   * EngagementSession table itself was not dropped (its production row count was
   * never verified), and removing the delegate from this prisma mock would make
   * the mock diverge from the client.
   */

});
