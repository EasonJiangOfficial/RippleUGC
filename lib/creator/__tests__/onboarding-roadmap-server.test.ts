import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    campaign: { count: vi.fn() },
    driveWatchFolder: { count: vi.fn() },
    connectedAccount: { count: vi.fn() },
    scheduledPost: { count: vi.fn() },
  },
  getPlanStatus: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/plan", () => ({ getPlanStatus: mocks.getPlanStatus }));

import {
  getCreatorOnboardingRoadmap,
  loadCreatorOnboardingSignals,
} from "@/lib/creator/onboarding-roadmap";

const USER_ID = "creator-1";

function seedCounts(counts: {
  campaigns?: number;
  driveFolders?: number;
  accounts?: number;
  joined?: number;
  plannedPosts?: number;
  publishedPosts?: number;
}) {
  mocks.prisma.campaign.count.mockResolvedValue(counts.campaigns ?? 0);
  mocks.prisma.driveWatchFolder.count.mockResolvedValue(counts.driveFolders ?? 0);
  mocks.prisma.connectedAccount.count.mockImplementation(
    (arg: { where?: { campaignId?: unknown } }) => {
      if (arg?.where && "campaignId" in (arg.where ?? {})) {
        return Promise.resolve(counts.joined ?? 0);
      }
      return Promise.resolve(counts.accounts ?? 0);
    },
  );
  mocks.prisma.scheduledPost.count.mockReset();
  mocks.prisma.scheduledPost.count
    .mockResolvedValueOnce(counts.plannedPosts ?? 0)
    .mockResolvedValueOnce(counts.publishedPosts ?? 0);
}

function seedPlan(plan: string, isTrialing = false) {
  mocks.getPlanStatus.mockResolvedValue({
    plan,
    trial: isTrialing ? { isTrialing: true } : { isTrialing: false },
  });
}

describe("loadCreatorOnboardingSignals", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedPlan("FREE");
    seedCounts({});
  });

  it("queries prisma with the acting user id and archived filter", async () => {
    await loadCreatorOnboardingSignals(USER_ID);

    expect(mocks.getPlanStatus).toHaveBeenCalledWith(USER_ID);
    expect(mocks.prisma.campaign.count).toHaveBeenCalledWith({
      where: { userId: USER_ID, archivedAt: null },
    });
    expect(mocks.prisma.driveWatchFolder.count).toHaveBeenCalledWith({
      where: { userId: USER_ID, driveTokenExpiry: { not: null } },
    });
    expect(mocks.prisma.connectedAccount.count).toHaveBeenCalledWith({
      where: { userId: USER_ID, disconnectedAt: null },
    });
    expect(mocks.prisma.scheduledPost.count).toHaveBeenCalledTimes(2);
  });

  it("queries planned posts with active status filter, including PARTIALLY_PUBLISHED", async () => {
    await loadCreatorOnboardingSignals(USER_ID);
    const plannedCall = mocks.prisma.scheduledPost.count.mock.calls[0]?.[0];
    expect(plannedCall?.where?.status?.in).toEqual(
      expect.arrayContaining([
        "SCHEDULED",
        "PENDING_APPROVAL",
        "PUBLISHING",
        "PUBLISHED",
        "PARTIALLY_PUBLISHED",
        "FAILED",
      ]),
    );
  });

  it("returns driveLinked true when linked folders exist", async () => {
    seedCounts({ driveFolders: 2 });
    const signals = await loadCreatorOnboardingSignals(USER_ID);
    expect(signals.driveLinked).toBe(true);
  });

  it("sets requiresDrive false for free non-trial users", async () => {
    seedPlan("FREE", false);
    const signals = await loadCreatorOnboardingSignals(USER_ID);
    expect(signals.requiresDrive).toBe(false);
    expect(signals.effectivePlan).toBe("FREE");
    expect(signals.isTrialing).toBe(false);
  });

  it("sets requiresDrive true for trialing free users", async () => {
    seedPlan("FREE", true);
    const signals = await loadCreatorOnboardingSignals(USER_ID);
    expect(signals.requiresDrive).toBe(true);
    expect(signals.isTrialing).toBe(true);
  });

  it.each(["PRO", "MAX", "ADMIN"] as const)(
    "sets requiresDrive true for %s plan",
    async (plan) => {
      seedPlan(plan, false);
      const signals = await loadCreatorOnboardingSignals(USER_ID);
      expect(signals.requiresDrive).toBe(true);
      expect(signals.effectivePlan).toBe(plan);
    },
  );

  it("defaults to FREE when plan status is null", async () => {
    mocks.getPlanStatus.mockResolvedValue(null);
    const signals = await loadCreatorOnboardingSignals(USER_ID);
    expect(signals.effectivePlan).toBe("FREE");
    expect(signals.requiresDrive).toBe(false);
  });

  it("returns all signal counts from prisma", async () => {
    seedCounts({
      campaigns: 3,
      driveFolders: 1,
      accounts: 2,
      plannedPosts: 5,
      publishedPosts: 1,
    });
    const signals = await loadCreatorOnboardingSignals(USER_ID);
    expect(signals).toMatchObject({
      campaignCount: 3,
      driveLinked: true,
      accountCount: 2,
      plannedPostCount: 5,
      publishedPostCount: 1,
    });
  });
});

describe("getCreatorOnboardingRoadmap", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedPlan("PRO");
  });

  it("builds a roadmap from loaded signals", async () => {
    seedCounts({
      campaigns: 1,
      driveFolders: 1,
      accounts: 1,
      plannedPosts: 2,
      publishedPosts: 0,
    });

    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);

    expect(roadmap.effectivePlan).toBe("PRO");
    expect(roadmap.requiresDrive).toBe(true);
    expect(roadmap.nextStep?.id).toBe("publish");
    // Plan step is complete (plannedPosts: 2) — owner directive 2026-07-17:
    // focusMode now clears at plan, not publish, so it's false here even
    // though publish is still the nextStep.
    expect(roadmap.focusMode).toBe(false);
    expect(roadmap.steps.find((s) => s.id === "drive")?.skipped).toBe(false);
  });

  it("skips drive in roadmap for free non-trial users", async () => {
    seedPlan("FREE", false);
    seedCounts({ campaigns: 1 });

    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);

    expect(roadmap.requiresDrive).toBe(false);
    expect(roadmap.steps.find((s) => s.id === "drive")?.skipped).toBe(true);
    expect(roadmap.total).toBe(4);
    expect(roadmap.nextStep?.id).toBe("accounts");
  });

  it("returns completed roadmap when all signals are satisfied", async () => {
    seedPlan("MAX");
    seedCounts({
      campaigns: 1,
      driveFolders: 1,
      accounts: 1,
      plannedPosts: 3,
      publishedPosts: 1,
    });

    const roadmap = await getCreatorOnboardingRoadmap(USER_ID);

    expect(roadmap.nextStep).toBeNull();
    expect(roadmap.focusMode).toBe(false);
    expect(roadmap.pct).toBe(100);
  });
});
