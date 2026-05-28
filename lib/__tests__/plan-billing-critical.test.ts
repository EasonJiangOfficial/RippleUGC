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

import { canCreatePost, canCreateWarmupSession } from "@/lib/plan";

describe("plan quota billing-critical behavior", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("counts only non-draft ScheduledPost rows against the daily post quota", async () => {
    mockUserFindUnique.mockResolvedValue({ plan: "FREE", trialEndsAt: null });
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
    mockUserFindUnique.mockResolvedValue({ plan: "FREE", trialEndsAt: null });
    mockScheduledPostCount.mockResolvedValue(3);

    const result = await canCreatePost("u1");

    expect(result.allowed).toBe(false);
    if (!result.allowed) {
      expect(result.reason).toContain("Daily post limit reached (3/3)");
    }
  });

  it("counts daily warmup sessions through EngagementSession, not enabled accounts", async () => {
    mockUserFindUnique.mockResolvedValue({ plan: "PRO", trialEndsAt: null });
    mockEngagementSessionCount.mockResolvedValue(9);

    const result = await canCreateWarmupSession("u1");

    expect(result.allowed).toBe(true);
    expect(mockEngagementSessionCount).toHaveBeenCalledWith({
      where: expect.objectContaining({
        sessionType: { in: ["pre-post", "post-post"] },
        connectedAccount: { userId: "u1" },
      }),
    });
  });

  it("blocks warmup session creation at the daily session cap", async () => {
    mockUserFindUnique.mockResolvedValue({ plan: "PRO", trialEndsAt: null });
    mockEngagementSessionCount.mockResolvedValue(10);

    const result = await canCreateWarmupSession("u1");

    expect(result.allowed).toBe(false);
    if (!result.allowed) {
      expect(result.reason).toContain("Daily auto warmup limit reached (10/10)");
    }
  });
});
