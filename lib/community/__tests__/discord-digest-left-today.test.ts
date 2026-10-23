/**
 * The Discord rundown's "X of Y left today" (lib/community/discord-digest.ts)
 * now uses the daily target's ONE "done" definition. It used to count every
 * ScheduledPost in the window — including the empty planner rows
 * prepareCreatorForDigest had just made — so it read "0 left" for every deal
 * with a linked account. Here the window holds two such empty rows
 * (`scheduledPost.count` → 2) and nothing filmed: the deal must read 2 left.
 * The real-database version is __tests__/qa/daily-target/dt-01.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    creatorViewSnapshot: { findMany: vi.fn() },
    campaign: { findMany: vi.fn() },
    scheduledPost: { count: vi.fn(), findMany: vi.fn() },
    platformPost: { findMany: vi.fn() },
    creatorTrendAlert: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/brand-view-stats", () => ({
  aggregateMemberViewStats: vi.fn(async () => ({ byCreator: new Map(), totalViews: 0, totalVideos: 0 })),
}));
vi.mock("@/lib/community/creator-todos", () => ({ getCreatorTodosForLeader: vi.fn(async () => []) }));
vi.mock("@/lib/community/self-todos", () => ({ getSelfTodosForCreator: vi.fn(async () => []) }));
vi.mock("@/lib/community/weekly-goals", () => ({ getWeeklyGoalsForCreator: vi.fn(async () => []) }));
vi.mock("@/lib/community/roadmap", () => ({ getMemberRoadmapProgressForLeader: vi.fn(async () => null) }));
vi.mock("@/lib/finances/creator-projection", () => ({ projectCreatorIncome: vi.fn(async () => null) }));
vi.mock("@/lib/posts/ensure-daily-rows", () => ({
  ensureDailyRows: vi.fn().mockResolvedValue({ created: 2 }),
  localDayWindowUtc: vi.fn(() => ({
    startUtc: new Date("2026-07-01T00:00:00.000Z"),
    endUtc: new Date("2026-07-02T00:00:00.000Z"),
  })),
}));

import { buildCreatorDigest } from "@/lib/community/discord-digest";

const NOW = new Date("2026-07-01T08:00:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.creatorViewSnapshot.findMany.mockResolvedValue([]);
  prismaMock.creatorTrendAlert.findMany.mockResolvedValue([]);
  prismaMock.user.findUnique.mockResolvedValue({ todosAndWeeklyGoalsEnabled: true });
  prismaMock.campaign.findMany.mockResolvedValue([
    { id: "c1", name: "Glow Serum", color: "#6366f1", dailyVideos: 2, brandId: null, brand: null },
  ]);
  prismaMock.scheduledPost.count.mockResolvedValue(2); // the two empty planner rows
  prismaMock.scheduledPost.findMany.mockResolvedValue([]); // none has a video
  prismaMock.platformPost.findMany.mockResolvedValue([]); // nothing live
});

const leftToday = async () => {
  const d = await buildCreatorDigest({ brandId: "org1", creatorId: "creator1", now: NOW });
  return d.videosTodayByBrand.flatMap((g) => g.campaigns.map((c) => `${c.name}: ${c.dueToday} of ${c.dailyTarget}`));
};

describe("Discord rundown — videos left today", () => {
  it("empty planner rows do not count as filmed", async () => {
    expect(await leftToday()).toEqual(["Glow Serum: 2 of 2"]);
  });

  it("a live video counts", async () => {
    prismaMock.platformPost.findMany.mockResolvedValue([
      {
        id: "pp1", platform: "TIKTOK", platformPostId: "t1", permalinkUrl: null, connectedAccountId: "acc1",
        viewCount: 5, postedAt: new Date("2026-07-01T06:00:00.000Z"), excludeFromEarnings: false,
        markedIrrelevantAt: null, manualEarningsOverride: null, paymentPerVideoSnapshot: null,
        unifiedVideoLink: null, connectedAccount: { campaignId: "c1" },
      },
    ]);
    expect(await leftToday()).toEqual(["Glow Serum: 1 of 2"]);
  });
});
