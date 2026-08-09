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
    // ⬅️ 2026-08-08 pricing ladder. `postsPerDay` 10→60 and 40→100 (owner: "for
    // pro do 60 and for max do 100"); `campaigns` 3/10→Infinity (a NORMAL
    // campaign is API posting only and costs Ripple $0, so there is nothing to
    // ration — the cost that DOES exist moved to BOOSTED campaigns, a separate
    // axis in lib/plan/boosted-campaigns.ts). `refreshesPerDay` and
    // `warmupsPerDay` are UNCHANGED; the owner gave posts/day and campaigns.
    expect(PLAN_LIMITS.PRO).toEqual({
      campaigns: Infinity,
      postsPerDay: 60,
      refreshesPerDay: 3,
      warmupsPerDay: 10,
    });
    expect(PLAN_LIMITS.MAX).toEqual({
      campaigns: Infinity,
      postsPerDay: 100,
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
    // ⬅️ 100 since 2026-08-08 (owner: "for max do 100").
    prismaMock.scheduledPost.count.mockResolvedValue(100);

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

  it("⬅️ INVERTED 2026-08-08 — MAX has NO campaign cap, so nothing blocks", async () => {
    // Was "blocks MAX exactly at the campaign cap" with a cap of 10. Normal
    // campaigns are API posting only and cost Ripple $0, so every SOLD tier is
    // uncapped now. INVERTED rather than deleted: if a sold tier ever regains a
    // finite cap, a paying customer starts getting refused at a number nobody
    // decided, and this is what catches it.
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: null,
    });
    prismaMock.campaign.count.mockResolvedValue(500);

    const result = await canCreateCampaign("u1");
    expect(result.allowed).toBe(true);
    // …and it did not even need to COUNT: the Infinity short-circuit returns
    // before the query, which is what keeps an unlimited tier off a hot path.
    expect(prismaMock.campaign.count).not.toHaveBeenCalled();
  });

  it("still blocks FREE at its cap of 1 — the ONLY capped tier left", async () => {
    // The other half of the inversion. FREE is the lapsed-trial terminal state,
    // not a purchasable tier, and it must stay capped or a lapsed account can
    // spin up campaigns indefinitely.
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "FREE",
      trialEndsAt: null,
    });
    prismaMock.campaign.count.mockResolvedValue(1);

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
