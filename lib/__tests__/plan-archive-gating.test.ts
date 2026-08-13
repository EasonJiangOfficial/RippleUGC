/**
 * Pins that lib/plan.ts gating is archive-aware:
 *   - canCreateCampaign / getCampaignLimit / getPlanStatus count only
 *     NON-archived campaigns (where archivedAt: null);
 *   - getPlanStatus emits `needsReconcile` when active campaigns exceed the cap.
 *
 * This is the backend half of the archive feature: an archived campaign must
 * never consume a plan slot, and an over-cap user must be flagged for the
 * forced reconcile gate. DB is fully mocked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn() },
    scheduledPost: { count: vi.fn() },
    campaign: { count: vi.fn(), updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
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

import { canCreateCampaign, getCampaignLimit, getPlanStatus } from "@/lib/plan";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("canCreateCampaign — archive-aware", () => {
  it("counts only active (archivedAt: null) campaigns toward the cap", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ plan: "FREE", trialEndsAt: null });
    prismaMock.campaign.count.mockResolvedValue(0);

    const result = await canCreateCampaign("u1");
    expect(result.allowed).toBe(true);
    expect(prismaMock.campaign.count).toHaveBeenCalledWith({
      where: { userId: "u1", archivedAt: null, masterCampaignId: null },
    });
  });

  it("lets a FREE user create when their only campaign is archived (active=0 < cap 1)", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ plan: "FREE", trialEndsAt: null });
    // The user has 1 archived + 0 active. The archived one doesn't count.
    prismaMock.campaign.count.mockResolvedValue(0);
    await expect(canCreateCampaign("u1")).resolves.toEqual({ allowed: true });
  });
});

describe("getCampaignLimit — archive-aware", () => {
  it("reports used = active campaign count only", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ plan: "PRO", trialEndsAt: null });
    prismaMock.campaign.count.mockResolvedValue(2);
    const { used, limit } = await getCampaignLimit("u1");
    expect(used).toBe(2);
    // ⬅️ 2026-08-08: PRO's campaign cap is `Infinity` — a NORMAL campaign is API
    // posting only and costs Ripple $0, so there is nothing to ration.
    // `getCampaignLimit` reports `null` for an unlimited tier (the UI renders no
    // "2 of 3"), which is the interesting half: it must not render "2 of
    // Infinity". The USED count is what this test is really about and it is
    // unchanged — still the archive-aware, own-campaigns-only count below.
    expect(limit).toBeNull();
    expect(prismaMock.campaign.count).toHaveBeenCalledWith({
      where: { userId: "u1", archivedAt: null, masterCampaignId: null },
    });
  });
});

describe("getPlanStatus — needsReconcile flag", () => {
  function mockUser(plan: string) {
    prismaMock.user.findUnique.mockResolvedValue({
      plan,
      planExpiresAt: null,
      trialEndsAt: null,
      trialPostsPublished: 0,
      trialCampaignsUsed: 0,
      trialDecisionMade: true,
      stripeSubscriptionId: null,
    });
    prismaMock.scheduledPost.count.mockResolvedValue(0);
  }

  it("flags needsReconcile when active campaigns exceed the plan cap", async () => {
    mockUser("FREE"); // cap 1
    prismaMock.campaign.count.mockResolvedValue(3); // 3 active > 1

    const status = await getPlanStatus("u1");
    expect(status?.needsReconcile).toBe(true);
    expect(status?.campaigns.used).toBe(3);
    expect(status?.campaigns.limit).toBe(1);
  });

  it("does NOT flag needsReconcile exactly at the cap (boundary)", async () => {
    mockUser("PRO"); // cap 3
    prismaMock.campaign.count.mockResolvedValue(3);
    const status = await getPlanStatus("u1");
    expect(status?.needsReconcile).toBe(false);
  });

  it("never flags needsReconcile for ADMIN (unlimited)", async () => {
    mockUser("ADMIN");
    prismaMock.campaign.count.mockResolvedValue(50);
    const status = await getPlanStatus("u1");
    expect(status?.needsReconcile).toBe(false);
  });

  it("counts active campaigns only (archivedAt: null) for the status", async () => {
    mockUser("FREE");
    prismaMock.campaign.count.mockResolvedValue(1);
    await getPlanStatus("u1");
    expect(prismaMock.campaign.count).toHaveBeenCalledWith({
      where: { userId: "u1", archivedAt: null, masterCampaignId: null },
    });
  });
});
