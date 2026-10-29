/**
 * THE NEW LITE, PRO AT 20, AND THE GRANDFATHERED LITE SUBSCRIBERS.
 *
 * Owner, 2026-10-23: *"there should be a lite plan for $29 they get 1 ugc deal
 * 5 posts a day, up the pro to 20 posts a day and get rid of credits"*. Asked
 * whether the existing Lite subscribers keep 3 UGC deals and 40 posts a day
 * (A) or move to the new limits (B): *"1. A"*.
 *
 * Every cap here is asserted at the gate that enforces it (`canCreateCampaign`,
 * `canCreatePost`, `remainingPostsToday`, `getCampaignLimit`, the /reconcile
 * status), not only in the table, because a table can be right while a gate
 * reads the wrong row.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn(), update: vi.fn() },
    scheduledPost: { count: vi.fn() },
    campaign: { count: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
    connectedAccount: { updateMany: vi.fn() },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/stripe", () => ({ stripe: {}, planForPriceId: vi.fn() }));

import {
  canCreateCampaign,
  canCreatePost,
  getCampaignLimit,
  PLAN_LIMITS,
  planLimitsFor,
  remainingPostsToday,
} from "@/lib/plan";
import { LEGACY_LITE_LIMITS, PLAN_LIMITS as MARKETED } from "@/lib/plan-features";
import { getReconcileStatus } from "@/lib/campaign-archive";
import { planUpgradeOffer } from "@/lib/plan/upgrade-offer";

/** A creator on `plan`, with or without the legacy Lite flag. */
function creator(plan: string, liteLegacyLimits?: boolean) {
  prismaMock.user.findUnique.mockResolvedValue({
    plan,
    trialEndsAt: null,
    stripeSubscriptionId: "sub_1",
    ...(liteLegacyLimits === undefined ? {} : { liteLegacyLimits }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.campaign.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.campaign.findMany.mockResolvedValue([]);
});

describe("the caps (owner, 2026-10-23)", () => {
  it("Lite is 1 UGC deal and 5 posts a day, in the marketed and the enforced table", () => {
    expect(MARKETED.lite).toEqual({ campaigns: 1, postsPerDay: 5, refreshesPerDay: 1 });
    expect(PLAN_LIMITS.LITE).toBe(MARKETED.lite);
  });

  it("Pro is 20 posts a day; its 3 UGC deals and 3 refreshes are unchanged", () => {
    expect(MARKETED.pro).toEqual({ campaigns: 3, postsPerDay: 20, refreshesPerDay: 3 });
  });

  it("Max is unchanged: 10 UGC deals, 40 posts a day", () => {
    expect(MARKETED.max).toEqual({ campaigns: 10, postsPerDay: 40, refreshesPerDay: 5 });
  });

  it("the legacy Lite caps are the old ones: 3 UGC deals, 40 posts a day", () => {
    expect(LEGACY_LITE_LIMITS).toEqual({ campaigns: 3, postsPerDay: 40, refreshesPerDay: 1 });
  });

  it("planLimitsFor applies the flag on LITE only", () => {
    expect(planLimitsFor("LITE", true)).toBe(LEGACY_LITE_LIMITS);
    expect(planLimitsFor("LITE", false)).toBe(PLAN_LIMITS.LITE);
    expect(planLimitsFor("LITE", null)).toBe(PLAN_LIMITS.LITE);
    expect(planLimitsFor("LITE", undefined)).toBe(PLAN_LIMITS.LITE);
    for (const plan of ["FREE", "PRO", "MAX", "ADMIN"] as const) {
      expect(planLimitsFor(plan, true)).toBe(PLAN_LIMITS[plan]);
    }
  });
});

describe("a NEW Lite subscriber gets 1 / 5", () => {
  it("is allowed a first UGC deal and refused a second", async () => {
    creator("LITE", false);
    prismaMock.campaign.count.mockResolvedValue(0);
    expect((await canCreateCampaign("u1")).allowed).toBe(true);
    prismaMock.campaign.count.mockResolvedValue(1);
    const refused = await canCreateCampaign("u1");
    expect(refused.allowed).toBe(false);
    if (refused.allowed) throw new Error("unreachable");
    expect(refused.reason).toContain("1 UGC Deal,");
  });

  it("is allowed a 5th post today and refused a 6th", async () => {
    creator("LITE");
    prismaMock.scheduledPost.count.mockResolvedValue(4);
    expect((await canCreatePost("u1")).allowed).toBe(true);
    prismaMock.scheduledPost.count.mockResolvedValue(5);
    expect((await canCreatePost("u1")).allowed).toBe(false);
  });

  it("is told 1 deal and 5 posts by the quantity reads the UI uses", async () => {
    creator("LITE", false);
    prismaMock.campaign.count.mockResolvedValue(0);
    await expect(getCampaignLimit("u1")).resolves.toEqual({ used: 0, limit: 1 });
    prismaMock.scheduledPost.count.mockResolvedValue(2);
    await expect(remainingPostsToday("u1")).resolves.toEqual({ limit: 5, usedToday: 2, remaining: 3 });
  });

  it("holding 3 deals, is asked to archive 2 at /reconcile", async () => {
    creator("LITE", false);
    prismaMock.campaign.count.mockResolvedValue(3);
    await expect(getReconcileStatus("u1")).resolves.toMatchObject({
      needsReconcile: true,
      campaignLimit: 1,
      mustArchive: 2,
    });
  });
});

describe("a LEGACY Lite subscriber (liteLegacyLimits) keeps 3 / 40", () => {
  it("is allowed a 3rd UGC deal and refused a 4th", async () => {
    creator("LITE", true);
    prismaMock.campaign.count.mockResolvedValue(2);
    expect((await canCreateCampaign("u1")).allowed).toBe(true);
    prismaMock.campaign.count.mockResolvedValue(3);
    expect((await canCreateCampaign("u1")).allowed).toBe(false);
  });

  it("is allowed a 40th post today and refused a 41st", async () => {
    creator("LITE", true);
    prismaMock.scheduledPost.count.mockResolvedValue(39);
    expect((await canCreatePost("u1")).allowed).toBe(true);
    prismaMock.scheduledPost.count.mockResolvedValue(40);
    expect((await canCreatePost("u1")).allowed).toBe(false);
  });

  it("is told 3 deals and 40 posts by the quantity reads the UI uses", async () => {
    creator("LITE", true);
    prismaMock.campaign.count.mockResolvedValue(3);
    await expect(getCampaignLimit("u1")).resolves.toEqual({ used: 3, limit: 3 });
    prismaMock.scheduledPost.count.mockResolvedValue(10);
    await expect(remainingPostsToday("u1")).resolves.toEqual({ limit: 40, usedToday: 10, remaining: 30 });
  });

  it("holding 3 deals, is never sent to /reconcile", async () => {
    creator("LITE", true);
    prismaMock.campaign.count.mockResolvedValue(3);
    await expect(getReconcileStatus("u1")).resolves.toMatchObject({
      needsReconcile: false,
      campaignLimit: 3,
      mustArchive: 0,
    });
  });

  it("reads the flag at every gate (the select asks for it)", async () => {
    creator("LITE", true);
    prismaMock.campaign.count.mockResolvedValue(0);
    prismaMock.scheduledPost.count.mockResolvedValue(0);
    await canCreateCampaign("u1");
    await canCreatePost("u1");
    await getCampaignLimit("u1");
    await remainingPostsToday("u1");
    await getReconcileStatus("u1");
    const selects = prismaMock.user.findUnique.mock.calls.map((c) => c[0].select);
    expect(selects).toHaveLength(5);
    for (const select of selects) expect(select.liteLegacyLimits).toBe(true);
  });
});

describe("the flag stops mattering off LITE", () => {
  it("a flagged user who moved to Pro gets Pro's 20 posts and 3 deals", async () => {
    creator("PRO", true);
    prismaMock.scheduledPost.count.mockResolvedValue(20);
    expect((await canCreatePost("u1")).allowed).toBe(false);
    prismaMock.scheduledPost.count.mockResolvedValue(19);
    expect((await canCreatePost("u1")).allowed).toBe(true);
    prismaMock.campaign.count.mockResolvedValue(1);
    await expect(getCampaignLimit("u1")).resolves.toEqual({ used: 1, limit: 3 });
  });

  it("a flagged user who moved to Max gets Max's caps", async () => {
    creator("MAX", true);
    prismaMock.campaign.count.mockResolvedValue(9);
    await expect(getCampaignLimit("u1")).resolves.toEqual({ used: 9, limit: 10 });
  });
});

describe("Pro is allowed 20 posts a day", () => {
  it("is allowed a 20th post and refused a 21st", async () => {
    creator("PRO");
    prismaMock.scheduledPost.count.mockResolvedValue(19);
    expect((await canCreatePost("u1")).allowed).toBe(true);
    prismaMock.scheduledPost.count.mockResolvedValue(20);
    expect((await canCreatePost("u1")).allowed).toBe(false);
  });
});

describe("/billing sells Pro from the caps the Lite creator actually holds", () => {
  it("a new Lite creator: every number goes up, nothing goes down", () => {
    const offer = planUpgradeOffer("LITE");
    expect(offer?.reasons).toEqual(
      expect.arrayContaining([
        "20 posts a day, up from 5",
        "3 UGC Deals, up from 1",
        "3 view refreshes a day, up from 1",
      ]),
    );
    expect(offer?.losses).toEqual([]);
  });

  it("a legacy Lite creator: 40 posts a day goes DOWN to 20, and no false 'up from' line", () => {
    const offer = planUpgradeOffer("LITE", { liteLegacyLimits: true });
    expect(offer?.losses).toEqual(["20 posts a day, down from 40"]);
    expect(offer?.reasons.join(" | ")).not.toMatch(/posts a day|UGC Deals/);
    expect(offer?.reasons).toContain("3 view refreshes a day, up from 1");
  });

  it("the flag changes nothing for a Pro creator", () => {
    expect(planUpgradeOffer("PRO", { liteLegacyLimits: true })).toEqual(planUpgradeOffer("PRO"));
  });
});
