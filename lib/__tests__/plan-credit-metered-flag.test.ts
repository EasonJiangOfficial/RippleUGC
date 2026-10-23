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
    campaign: { count: vi.fn(), updateMany: vi.fn() },
    brandMembership: { count: vi.fn() },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/stripe", () => ({ stripe: {}, planForPriceId: vi.fn() }));
// TRIAL_FREE_POSTS is the trial post budget getPlanStatus reports; a partial
// mock would leave `trial.postsLimit` undefined here.
// ⚠️ SPREAD THE REAL MODULE. A hand-written factory silently omits every export
// added later: `getPlanStatus` gained a `needsFreePlanUpgrade` call when the
// free plan was retired (owner ruling, 2026-08-11) and every explicit factory
// here broke at once with "No <name> export is defined on the mock" — a failure
// that names the mock, not the change that caused it. `importOriginal` keeps
// unstubbed exports real, so the next addition cannot break these files.
vi.mock("@/lib/trial-gate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/trial-gate")>()),
  needsTrialDecision: () => false,
  TRIAL_FREE_POSTS: 5,
}));

import { getPlanStatus } from "@/lib/plan";

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.scheduledPost.count.mockResolvedValue(0);
  prismaMock.campaign.count.mockResolvedValue(0);
  prismaMock.campaign.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.brandMembership.count.mockResolvedValue(0);
});

function mockUser(plan: string, over: Record<string, unknown> = {}) {
  prismaMock.user.findUnique.mockResolvedValue({
    plan,
    planExpiresAt: null,
    trialEndsAt: null,
    trialPostsPublished: 0,
    trialCampaignsUsed: 0,
    trialDecisionMade: true,
    stripeSubscriptionId: null,
    ...over,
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

  // A FULL admin keeps MAX features but is never debited (2026-10-12, the
  // debit's check 0a): unmetered AND unlimited, so the create page still
  // mounts the credit card and shows it as unlimited.
  it("gives a real ADMIN role MAX features, unlimited credits and no decide redirect", async () => {
    mockUser("FREE", { adminRole: "ADMIN", trialDecisionMade: false });
    const status = await getPlanStatus("u1");
    expect(status).toMatchObject({
      plan: "MAX",
      isAdmin: true,
      creditMetered: false,
      creditUnlimited: true,
      needsDecision: false,
      creatorTrialOfferAvailable: false,
    });
  });

  it("a MAX creator is metered and not unlimited", async () => {
    mockUser("MAX");
    const status = await getPlanStatus("u1");
    expect(status).toMatchObject({ creditMetered: true, creditUnlimited: false });
  });

  it.each([
    ["a SCOPED admin", { adminRole: "USER", adminCapabilities: ["BOOSTED_CAMPAIGNS"] }],
    ["a REVIEWER", { adminRole: "REVIEWER" }],
  ])("%s on MAX is charged like a creator: metered, not unlimited", async (_label, over) => {
    mockUser("MAX", over);
    const status = await getPlanStatus("u1");
    expect(status).toMatchObject({ plan: "MAX", isAdmin: false, creditMetered: true, creditUnlimited: false });
  });
});
