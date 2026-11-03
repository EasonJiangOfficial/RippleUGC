/**
 * `dealCapStatus` is the one read behind `canCreateCampaign`: the creator's own
 * refusal sentence and a coach's sentence about a student are both built from
 * it, so the numbers can never differ.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn() },
    campaign: { count: vi.fn() },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/stripe", () => ({ stripe: {}, planForPriceId: vi.fn() }));

import { canCreateCampaign, dealCapRefusalReason, dealCapStatus } from "@/lib/plan";

function userOn(plan: string, held: number, extra: Record<string, unknown> = {}) {
  prismaMock.user.findUnique.mockResolvedValue({ plan, trialEndsAt: null, ...extra });
  prismaMock.campaign.count.mockResolvedValue(held);
}

beforeEach(() => vi.clearAllMocks());

describe("dealCapStatus", () => {
  it("reports plan, cap and count, refused AT the cap", async () => {
    userOn("PRO", 2);
    await expect(dealCapStatus("u1")).resolves.toEqual({
      allowed: true, plan: "PRO", limit: 3, count: 2, trialEnded: false,
    });
    userOn("PRO", 3);
    await expect(dealCapStatus("u1")).resolves.toEqual({
      allowed: false, plan: "PRO", limit: 3, count: 3, trialEnded: false,
    });
  });

  it("a lapsed trial is trialEnded", async () => {
    userOn("FREE", 1);
    await expect(dealCapStatus("u1")).resolves.toMatchObject({ allowed: false, plan: "FREE", trialEnded: true });
  });

  it("an uncapped admin is never counted", async () => {
    userOn("MAX", 50, { adminRole: "ADMIN" });
    await expect(dealCapStatus("u1")).resolves.toMatchObject({ allowed: true, limit: Infinity, count: 0 });
    expect(prismaMock.campaign.count).not.toHaveBeenCalled();
  });

  it("a missing user is null", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    await expect(dealCapStatus("u1")).resolves.toBeNull();
  });
});

describe("canCreateCampaign builds its sentence from dealCapStatus", () => {
  it("a refusal carries the status and the sentence made from it", async () => {
    userOn("LITE", 1);
    const status = await dealCapStatus("u1");
    const check = await canCreateCampaign("u1");
    expect(check).toEqual({ allowed: false, reason: dealCapRefusalReason(status!), cap: status });
    expect(check.allowed === false && check.reason).toBe(
      "Ripple Lite includes 1 UGC Deal, and you have 1. Archive one you have finished, " +
        "or upgrade for more. Archiving keeps all of its posts and data.",
    );
  });

  it("an allowed check is exactly { allowed: true }, and a missing user keeps its sentence", async () => {
    userOn("MAX", 2);
    await expect(canCreateCampaign("u1")).resolves.toEqual({ allowed: true });
    prismaMock.user.findUnique.mockResolvedValue(null);
    await expect(canCreateCampaign("u1")).resolves.toEqual({ allowed: false, reason: "User not found" });
  });
});
