/**
 * `getPlanStatus().creditMetered` (lib/plan.ts) — THE gate the client reads
 * to decide whether /posts/create mounts the Hyper Credits balance card. (It
 * used to pick between that card and a legacy daily-quota pill; the pill and
 * lib/planner/upload-counter.ts are gone — there is no daily cap any more —
 * so this flag now gates the credit surface alone.)
 *
 * Must be `true` for PRO/MAX and `false` for FREE/LITE — mirrors
 * lib/credits/plans.ts `isCreditMeteredPlan` exactly, computed from the same
 * `effectivePlan` every other field on the status derives from. DB fully
 * mocked, same pattern as plan-archive-gating.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn() },
    scheduledPost: { count: vi.fn() },
    campaign: { count: vi.fn() },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/stripe", () => ({ stripe: {}, planForPriceId: vi.fn() }));
// TRIAL_FREE_POSTS is the trial post budget getPlanStatus reports; a partial
// mock would leave `trial.postsLimit` undefined here.
vi.mock("@/lib/trial-gate", () => ({
  needsTrialDecision: () => false,
  TRIAL_FREE_POSTS: 5,
}));

import { getPlanStatus } from "@/lib/plan";

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.scheduledPost.count.mockResolvedValue(0);
  prismaMock.campaign.count.mockResolvedValue(0);
});

function mockUser(plan: string) {
  prismaMock.user.findUnique.mockResolvedValue({
    plan,
    planExpiresAt: null,
    trialEndsAt: null,
    trialPostsUsed: 0,
    trialCampaignsUsed: 0,
    trialDecisionMade: true,
    stripeSubscriptionId: null,
  });
}

describe("getPlanStatus — creditMetered", () => {
  it("is true for PRO", async () => {
    mockUser("PRO");
    const status = await getPlanStatus("u1");
    expect(status?.creditMetered).toBe(true);
  });

  it("is true for MAX", async () => {
    mockUser("MAX");
    const status = await getPlanStatus("u1");
    expect(status?.creditMetered).toBe(true);
  });

  it("is false for LITE — outside the credit system entirely (spec Q8)", async () => {
    mockUser("LITE");
    const status = await getPlanStatus("u1");
    expect(status?.creditMetered).toBe(false);
  });

  it("is false for FREE", async () => {
    mockUser("FREE");
    const status = await getPlanStatus("u1");
    expect(status?.creditMetered).toBe(false);
  });
});
