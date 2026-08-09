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

  it("allows a free user's first 3 posts today and blocks the 4th", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "FREE",
      trialEndsAt: null,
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
    // ⬅️ 2026-08-08: PRO's daily cap is 60 (owner: "for pro do 60"), up from 10.
    prismaMock.scheduledPost.count.mockResolvedValue(60);

    const result = await canCreatePost("u1");

    expect(result.allowed).toBe(false);
    if (!result.allowed) {
      expect(result.reason).toContain("Daily post limit reached (60/60)");
    }
  });

  it("blocks a max user's post past the daily cap", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: null,
    });
    // ⬅️ 2026-08-08: MAX's daily cap is 100 (owner: "for max do 100"), up from 40.
    prismaMock.scheduledPost.count.mockResolvedValue(100);

    const result = await canCreatePost("u1");

    expect(result.allowed).toBe(false);
    if (!result.allowed) {
      expect(result.reason).toContain("Daily post limit reached (100/100)");
    }
  });

  it("excludes drafts from the daily limit query", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "FREE",
      trialEndsAt: null,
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
