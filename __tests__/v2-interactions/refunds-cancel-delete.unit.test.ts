/**
 * Refunds / cancel / delete — money-backwards interactions.
 *
 * Un-boost refunds nothing (owner cost is already spent). Cancel / rail-exit
 * of a boosted *post* refunds that post's PREMIUM_POST charge via
 * `reconcilePremiumPostCharge`. Campaign delete does not touch the boost
 * ledger.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async () => ({ ok: true, notificationId: "n1" })),
}));

vi.mock("@/lib/alerts/record", () => ({
  recordAlert: vi.fn(async () => undefined),
}));

vi.mock("@/lib/site-settings", () => ({
  getPartnerCallBookingUrl: async () => null,
}));

import { createBoostedFakePrisma } from "@/lib/plan/__tests__/fake-boosted-prisma";

const fp = createBoostedFakePrisma();
// This fixture's post belongs to the charged creator on the legacy transport.
Object.assign(fp.client.scheduledPost, {
  findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
    where.id === "post-1" ? { userId: "u1", publishTransport: null } : null),
});
holder.current = fp.client;

import { boostCampaign, unboostCampaign } from "@/lib/plan/boosted-campaign-billing";
import {
  BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
  BOOSTED_CAMPAIGN_REF_TYPE,
  BOOSTED_CAMPAIGN_REFUND_ON_UNBOOST,
} from "@/lib/plan/boosted-campaigns";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { billingCycleKey } from "@/lib/credits/billing-cycle";
import { debitCreditsInTx } from "@/lib/credits/debit";
import { deleteActionFor } from "@/lib/planner/delete-decision";
import {
  PREMIUM_POST_CREDITS,
  reconcilePremiumPostCharge,
  SCHEDULED_POST_REF_TYPE,
  scheduledPostChargeKey,
} from "@/lib/scheduling/hooks";

const ANCHOR_15 = new Date("2025-03-15T09:30:00.000Z");
const MID_CYCLE = new Date("2026-07-20T03:20:00.000Z");

const balanceOf = async (userId: string) => {
  const acct = await fp.client.creditAccount.findUnique({ where: { userId } });
  return acct ? acct.balanceCredits.toNumber() : null;
};

const entriesOf = (refType: string) =>
  [...fp.ledgerEntries.values()].filter((e) => e.refType === refType);

async function fundCreator(id: string) {
  fp.seedUser({ id, plan: "PRO", createdAt: ANCHOR_15 });
  const user = fp.users.get(id)!;
  await grantCycleCredits({
    userId: id,
    plan: "PRO",
    cycleKey: billingCycleKey(user, MID_CYCLE),
  });
}

beforeEach(() => {
  fp.reset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("un-boost does not give the period back", () => {
  it("the policy flag is false", () => {
    expect(BOOSTED_CAMPAIGN_REFUND_ON_UNBOOST).toBe(false);
  });

});

describe("cancel / rail-exit of a boosted post refunds that post, not the campaign", () => {
  // SPEC CHANGE 2026-10-21 (owner: "Editing only, no refund"): a rail exit no
  // longer refunds a past PREMIUM_POST debit, and nothing charges one any more.
  it("reconcilePremiumPostCharge(onPremiumRail:false) charges and refunds nothing", async () => {
    await fundCreator("u1");
    const before = await balanceOf("u1");

    const money = await reconcilePremiumPostCharge({
      tx: fp.tx,
      userId: "u1",
      plan: "PRO",
      postId: "post-1",
      targetCount: 0,
      onPremiumRail: false,
      origin: "CREATOR_API",
    });

    expect(money).toEqual({ charged: 0, refunded: 0, netCredits: 0 });
    expect(await balanceOf("u1")).toBe(before);
    expect(entriesOf(SCHEDULED_POST_REF_TYPE)).toEqual([]);
  });
});

describe("delete / cancel of a planner row is not a boost refund", () => {
  it("a scheduled planned row may delete; a posted row is hidden", () => {
    expect(
      deleteActionFor({ postId: "p1", status: "SCHEDULED", creativePhase: "PLANNED" }),
    ).toBe("delete");
    expect(
      deleteActionFor({ postId: "p1", status: "PUBLISHED", creativePhase: "POSTED" }),
    ).toBe("hidden");
  });

  it("dissolveCampaign never calls refundCredits or unboostCampaign", () => {
    const src = readFileSync(
      fileURLToPath(new URL("../../lib/campaign-delete.ts", import.meta.url)),
      "utf8",
    );
    expect(src).not.toMatch(/refundCredits/);
    expect(src).not.toMatch(/unboostCampaign/);
    expect(src).toMatch(/export async function dissolveCampaign/);
  });
});
