import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, requireSessionMock } = vi.hoisted(() => ({
  prismaMock: {
    user: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    scheduledPost: {
      count: vi.fn(),
    },
    campaign: {
      count: vi.fn(),
    },
    connectedAccount: {
      updateMany: vi.fn(),
    },
  },
  requireSessionMock: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));
vi.mock("@/lib/stripe", () => ({
  stripe: {},
  planForPriceId: vi.fn(),
}));

import {
  PLAN_LIMITS,
  canCreateCampaign,
  canCreatePost,
  requireMaxUser,
} from "@/lib/plan";

describe("PLAN_LIMITS", () => {
  it("exposes the backend limits for every plan", () => {
    expect(PLAN_LIMITS.FREE).toEqual({
      campaigns: 1,
      postsPerDay: 3,
      // Refresh is a paid feature — enforced at 0 for FREE in both refresh
      // routes; the marketed number mirrors that (see plan-features.ts).
      refreshesPerDay: 0,
      warmupsPerDay: 0,
    });
    expect(PLAN_LIMITS.PRO).toEqual({
      campaigns: 3,
      postsPerDay: 10,
      refreshesPerDay: 3,
      warmupsPerDay: 10,
    });
    expect(PLAN_LIMITS.MAX).toEqual({
      campaigns: 10,
      postsPerDay: 40,
      refreshesPerDay: 5,
      warmupsPerDay: 25,
    });
  });
});

describe("canCreatePost", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("counts one ScheduledPost row per post, not PostTarget rows", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "PRO",
      trialEndsAt: null,
    });
    prismaMock.scheduledPost.count.mockResolvedValue(9);

    await expect(canCreatePost("u1")).resolves.toEqual({ allowed: true });
    expect(prismaMock.scheduledPost.count).toHaveBeenCalledWith({
      where: {
        userId: "u1",
        videoId: { not: null },
        createdAt: { gte: expect.any(Date), lt: expect.any(Date) },
      },
    });
  });

  it("blocks MAX exactly at the daily post cap", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: null,
    });
    prismaMock.scheduledPost.count.mockResolvedValue(40);

    const result = await canCreatePost("u1");
    expect(result.allowed).toBe(false);
  });

  it("treats an active trial as MAX", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "FREE",
      trialEndsAt: new Date(Date.now() + 60_000),
    });
    prismaMock.scheduledPost.count.mockResolvedValue(29);

    await expect(canCreatePost("u1")).resolves.toEqual({ allowed: true });
  });
});

describe("canCreateCampaign", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("blocks MAX exactly at the campaign cap", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: null,
    });
    prismaMock.campaign.count.mockResolvedValue(10);

    const result = await canCreateCampaign("u1");
    expect(result.allowed).toBe(false);
  });
});

describe("requireMaxUser", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireSessionMock.mockResolvedValue({ userId: "u1", error: null });
  });

  it("blocks paid PRO users from Max-only features", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "PRO",
      trialEndsAt: null,
    });

    const result = await requireMaxUser();
    expect(result.userId).toBeNull();
    expect(result.error?.status).toBe(403);
  });

  it("allows active trial users as MAX", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: new Date(Date.now() + 60_000),
    });

    const result = await requireMaxUser();
    expect(result.userId).toBe("u1");
    expect(result.error).toBeNull();
  });
});
