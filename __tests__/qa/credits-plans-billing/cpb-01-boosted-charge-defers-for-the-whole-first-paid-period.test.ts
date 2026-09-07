/** Regression: the first paid period is funded even when its activation grant uses the next anniversary key. */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { grantCreditsOnPlanActivation } from "@/lib/credits/activation";
import { billingCycleKey, nextBillingCycleKey } from "@/lib/credits/billing-cycle";
import { runBoostedCampaignCharges } from "@/lib/plan/boosted-campaign-billing";

const UID = "qa-cpb01-newpro";
const ACTIVATE = new Date();
const anchor = ACTIVATE.getUTCDate() === 1 ? 15 : 1;
const SIGNUP = new Date(Date.UTC(ACTIVATE.getUTCFullYear() - 1, 0, anchor, 9));

async function wipe() {
  await prisma.creditLedgerEntry.deleteMany({ where: { userId: UID } });
  await prisma.creditCycleEvent.deleteMany({ where: { userId: UID } });
  await prisma.creditAccount.deleteMany({ where: { userId: UID } });
  await prisma.campaign.deleteMany({ where: { userId: UID } });
  await prisma.user.deleteMany({ where: { id: UID } });
}

beforeAll(async () => {
  await wipe();
  await prisma.user.create({
    data: {
      id: UID, email: `${UID}@qa.ripple.local`, name: "CPB01", passwordHash: "x",
      emailVerified: true, onboardingCompleted: true, plan: "PRO", createdAt: SIGNUP,
      isCreatorEnabled: true, stripeCustomerId: "cus_qa_cpb01",
      stripeSubscriptionId: "sub_qa_cpb01", stripePriceId: "price_qa_price_monthly",
      stripePriceAmountCents: 14900, stripePriceInterval: "month",
    },
  });
  for (const n of [1, 2]) {
    await prisma.campaign.create({
      data: {
        id: `qa-cpb01-camp-${n}`, userId: UID, name: `CPB01 Boosted ${n}`,
        fulfilment: "BOOSTED", boostedAt: new Date(ACTIVATE.getTime() - n * 3_600_000),
      } as never,
    });
  }
  await grantCreditsOnPlanActivation(UID, ACTIVATE);
});
afterAll(wipe);

describe("credits-plans-billing-01: an upfront activation grant funds the first paid period", () => {
  it("preserves the writer's next-period grant key and charges the containing period exactly once", async () => {
    const user = { createdAt: SIGNUP };
    const containing = billingCycleKey(user, ACTIVATE);
    const next = nextBillingCycleKey(user, ACTIVATE);
    const events = await prisma.creditCycleEvent.findMany({
      where: { userId: UID, kind: "GRANT" }, select: { cycleKey: true },
    });
    expect(next).not.toBe(containing);
    expect(events.map((event) => event.cycleKey)).toEqual([next]);
    // The grant was committed by beforeAll. Sweep after that actual commit time.
    const tick = new Date(Date.now() + 1_000);
    await runBoostedCampaignCharges({ now: tick });
    await runBoostedCampaignCharges({ now: tick });
    const debits = await prisma.creditLedgerEntry.findMany({
      where: { userId: UID, type: "DEBIT" }, select: { cycleKey: true },
    });
    expect(debits).toEqual([{ cycleKey: containing }]);
  });
});
