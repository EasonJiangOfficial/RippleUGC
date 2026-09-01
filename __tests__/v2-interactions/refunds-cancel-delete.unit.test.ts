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
holder.current = fp.client;

import {
  runBoostedCampaignCharges,
  unboostCampaign,
} from "@/lib/plan/boosted-campaign-billing";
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

  it("unboostCampaign writes no REFUND and leaves a CHARGED period spent", async () => {
    // ⬅️ RE-POINTED 2026-08-31 (owner: *"For Pro Yeah limited to three boosted
    // campaigns. Once they meet the three, then obviously make them upgrade to
    // max, which is unlimited boosted campaigns."*).
    //
    // USED TO ASSERT the same thing about a PAID EXTRA created by
    // `boostCampaign`: two boosts on PRO, the second of which was charged 30
    // credits on the spot. `boostCampaign` cannot charge anything any more, and
    // it cannot even create a fourth boosted campaign — so the DEBIT this case
    // needs comes from where it still legitimately comes from: the MONTHLY
    // driver, billing a GRANDFATHERED roster that is already over the
    // inclusion. The claim is untouched — UN-BOOSTING REFUNDS NOTHING — and it
    // stays non-vacuous because a real DEBIT is asserted before the un-boost.
    await fundCreator("u1");
    for (const [i, id] of ["fill1", "fill2", "c1", "c2"].entries()) {
      fp.seedCampaign({
        id,
        userId: "u1",
        fulfilment: "BOOSTED",
        boostedAt: new Date(`2026-05-0${i + 1}T00:00:00.000Z`),
      });
    }

    // PRO includes three; `c2` boosted last, so `c2` is the one that bills.
    const sweep = await runBoostedCampaignCharges({ now: MID_CYCLE });
    expect(sweep).toMatchObject({
      charged: 1,
      chargedCredits: BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
      included: 3,
    });
    const afterCharge = await balanceOf("u1");
    expect(entriesOf(BOOSTED_CAMPAIGN_REF_TYPE).some((e) => e.type === "DEBIT")).toBe(true);

    const res = await unboostCampaign({ userId: "u1", campaignId: "c2", now: MID_CYCLE });

    expect(res.ok).toBe(true);
    expect(await balanceOf("u1")).toBe(afterCharge);
    expect(entriesOf(BOOSTED_CAMPAIGN_REF_TYPE).some((e) => e.type === "REFUND")).toBe(false);
    // ⛳ NOT a price pin — `lib/plan/__tests__/boosted-campaigns.test.ts` owns
    // the figure. This asserts the charge is NON-ZERO, which is what makes the
    // "no REFUND entry" assertion above mean anything: refunding nothing is
    // trivially true, so a 0 here would make this whole case pass vacuously.
    // Written as `toBe(50)` until 2026-08-26, when the owner moved the price to
    // 30 and three files broke on a number none of them was testing.
    expect(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH).toBeGreaterThan(0);
  });
});

describe("cancel / rail-exit of a boosted post refunds that post, not the campaign", () => {
  it("reconcilePremiumPostCharge(onPremiumRail:false) refunds the post charge", async () => {
    await fundCreator("u1");
    const cycleKey = billingCycleKey(fp.users.get("u1")!, MID_CYCLE);
    const debit = await debitCreditsInTx(fp.tx, {
      userId: "u1",
      plan: "PRO",
      action: "PREMIUM_POST",
      unitCount: 2,
      refType: SCHEDULED_POST_REF_TYPE,
      refId: "post-1",
      idempotencyKey: scheduledPostChargeKey("post-1"),
      cycleKey,
    });
    expect(debit.ok).toBe(true);
    const afterDebit = await balanceOf("u1");

    const money = await reconcilePremiumPostCharge({
      tx: fp.tx,
      userId: "u1",
      plan: "PRO",
      postId: "post-1",
      targetCount: 0,
      onPremiumRail: false,
      origin: "CREATOR_API",
    });

    expect(money.refunded).toBe(PREMIUM_POST_CREDITS * 2);
    expect(await balanceOf("u1")).toBe((afterDebit ?? 0) + PREMIUM_POST_CREDITS * 2);
    expect(entriesOf(SCHEDULED_POST_REF_TYPE).some((e) => e.type === "REFUND")).toBe(true);
    expect(entriesOf(BOOSTED_CAMPAIGN_REF_TYPE).some((e) => e.type === "REFUND")).toBe(false);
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
