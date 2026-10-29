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
    brandMembership: { count: vi.fn() },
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
  prismaMock.brandMembership.count.mockResolvedValue(0);
});

describe("canCreateCampaign — archive-aware", () => {
  it("gives a real ADMIN role MAX's unlimited deal capacity on a stored LITE tier", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "LITE",
      adminRole: "ADMIN",
      trialEndsAt: null,
      stripeSubscriptionId: null,
      trialDecisionMade: true,
    });

    await expect(canCreateCampaign("u1")).resolves.toEqual({ allowed: true });
    expect(prismaMock.campaign.count).not.toHaveBeenCalled();
  });

  it("counts only active (archivedAt: null) campaigns toward the cap", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ plan: "FREE", trialEndsAt: null });
    prismaMock.campaign.count.mockResolvedValue(0);

    const result = await canCreateCampaign("u1");
    expect(result.allowed).toBe(true);
    expect(prismaMock.campaign.count).toHaveBeenCalledWith({
      where: expect.objectContaining({ userId: "u1", archivedAt: null, masterCampaignId: null }),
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
  it("reports unlimited deals for a real ADMIN role on a stored LITE tier", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "LITE",
      adminRole: "ADMIN",
      trialEndsAt: null,
      stripeSubscriptionId: null,
      trialDecisionMade: true,
    });
    prismaMock.campaign.count.mockResolvedValue(8);

    await expect(getCampaignLimit("u1")).resolves.toEqual({ used: 8, limit: null });
  });

  it("reports used = active campaign count only", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ plan: "PRO", trialEndsAt: null });
    prismaMock.campaign.count.mockResolvedValue(2);
    const { used, limit } = await getCampaignLimit("u1");
    expect(used).toBe(2);
    // ⬅️ 2026-10-21: PRO is capped at 3, the pre-V2 number (owner: "Old plans
    // exactly"), so the UI renders a real "2 of 3". `null` remains the wire
    // spelling of UNLIMITED and is still what a full admin reports. The USED
    // count is what this test is really about and it is unchanged — still the
    // archive-aware, own-campaigns-only count below.
    expect(limit).toBe(3);
    expect(prismaMock.campaign.count).toHaveBeenCalledWith({
      where: expect.objectContaining({ userId: "u1", archivedAt: null, masterCampaignId: null }),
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

  it("never flags a real full admin on stored LITE for reconcile", async () => {
    mockUser("LITE");
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "LITE",
      adminRole: "ADMIN",
      planExpiresAt: null,
      trialEndsAt: new Date("2020-01-01T00:00:00Z"),
      trialPostsPublished: 0,
      trialCampaignsUsed: 0,
      trialDecisionMade: false,
      stripeSubscriptionId: null,
    });
    prismaMock.campaign.count.mockResolvedValue(50);

    const status = await getPlanStatus("u1");

    expect(status?.needsReconcile).toBe(false);
    expect(status?.campaigns.limit).toBe(Infinity);
  });

  it("counts active campaigns only (archivedAt: null) for the status", async () => {
    mockUser("FREE");
    prismaMock.campaign.count.mockResolvedValue(1);
    await getPlanStatus("u1");
    expect(prismaMock.campaign.count).toHaveBeenCalledWith({
      where: expect.objectContaining({ userId: "u1", archivedAt: null, masterCampaignId: null }),
    });
  });

  it("does not send a Lite creator to reconcile for exempt program rows", async () => {
    mockUser("LITE");
    // One personal deal (2026-10-23 ruling: Lite holds 1) plus a community
    // program, open master, and org root.
    // Prisma applies the canonical exclusion in the count query.
    prismaMock.campaign.count.mockImplementation(async ({ where }) =>
      where.AND?.[1]?.OR?.[0]?.brandId === null ? 1 : 4,
    );

    const status = await getPlanStatus("u1");
    expect(status?.campaigns.used).toBe(1);
    expect(status?.needsReconcile).toBe(false);
  });
});

describe("owner 2026-10-21 — over the restored cap: existing deals STAY, only the next one is refused", () => {
  function subscriber(plan: "PRO" | "MAX") {
    prismaMock.user.findUnique.mockResolvedValue({
      plan,
      planExpiresAt: null,
      trialEndsAt: null,
      trialPostsPublished: 0,
      trialCampaignsUsed: 0,
      trialDecisionMade: true,
      stripeSubscriptionId: "sub_1",
    });
    prismaMock.scheduledPost.count.mockResolvedValue(0);
  }

  it("refuses a PRO creator's 4th deal at the cap of 3", async () => {
    subscriber("PRO");
    prismaMock.campaign.count.mockResolvedValue(3);

    const result = await canCreateCampaign("u1");

    expect(result.allowed).toBe(false);
    if (!result.allowed) expect(result.reason).toContain("3 UGC Deals");
    // The refusal reads the count; it never archives or rewrites a deal.
    expect(prismaMock.campaign.updateMany).not.toHaveBeenCalled();
  });

  it("still allows the 3rd PRO deal (2 held)", async () => {
    subscriber("PRO");
    prismaMock.campaign.count.mockResolvedValue(2);
    await expect(canCreateCampaign("u1")).resolves.toEqual({ allowed: true });
  });

  it("a PRO creator already holding 5 deals is NOT sent to the reconcile chooser", async () => {
    subscriber("PRO");
    prismaMock.campaign.count.mockResolvedValue(5);

    const status = await getPlanStatus("u1");

    expect(status?.campaigns.used).toBe(5);
    expect(status?.campaigns.limit).toBe(3);
    expect(status?.needsReconcile).toBe(false);
    await expect(canCreateCampaign("u1")).resolves.toMatchObject({ allowed: false });
  });

  it("a MAX creator holding 14 deals keeps them all and is refused the 15th", async () => {
    subscriber("MAX");
    prismaMock.campaign.count.mockResolvedValue(14);

    const status = await getPlanStatus("u1");

    expect(status?.campaigns.limit).toBe(10);
    expect(status?.needsReconcile).toBe(false);
    await expect(canCreateCampaign("u1")).resolves.toMatchObject({ allowed: false });
  });

  it("LITE keeps the forced chooser exactly as before: its cap did not move", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      plan: "LITE",
      planExpiresAt: null,
      trialEndsAt: null,
      trialPostsPublished: 0,
      trialCampaignsUsed: 0,
      trialDecisionMade: true,
      stripeSubscriptionId: "sub_1",
    });
    prismaMock.scheduledPost.count.mockResolvedValue(0);
    prismaMock.campaign.count.mockResolvedValue(5);

    const status = await getPlanStatus("u1");
    expect(status?.needsReconcile).toBe(true);
  });
});
