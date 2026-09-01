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
// ⛳ SPREADS THE REAL MODULE (v2 merge, 2026-08-31). This stub listed
// `needsTrialDecision` alone, which was the whole trial-gate surface `lib/plan.ts`
// touched on `main`. This branch's `EFFECTIVE_PLAN_SELECT` also pulls
// `TRIAL_POSTS_SELECT` (the trial's post budget rides along in the same Prisma
// select), so a hand-listed mock now fails at import with "No export is defined".
// Spreading keeps the one behaviour this file actually pins — the gate never
// fires — without having to track every constant the gate grows.
vi.mock("@/lib/trial-gate", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/trial-gate")>()),
  needsTrialDecision: () => false,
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
