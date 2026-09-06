/**
 * credits-plans-billing-01 — a new paid subscriber's boosted campaigns are never charged
 * for the WHOLE of their first billing period.
 *
 * `grantCreditsOnPlanActivation` deliberately defers a mid-period first grant to the NEXT
 * period key (lib/credits/activation.ts:186-193, mirrored by cycle-driver.ts:427-430), so the
 * CONTAINING period never gets a `CreditCycleEvent` GRANT. The boosted charge sweep's
 * GRANT-FIRST gate (lib/plan/boosted-campaign-billing.ts:1509-1531) looks the event up under
 * `billingCycleKey(user, now)` — the CONTAINING key — finds nothing, and defers every tick
 * until the keys align.
 *
 * MEASURED in lane credits_plans_billing: signup 2026-08-15 (anchor day 15), activated
 * 2026-09-20, two BOOSTED campaigns (PRO includes 1, so campaign 2 is chargeable at 30/mo).
 * 25 consecutive daily sweeps returned deferred=1 and charged=0; the first charge landed on
 * 2026-10-15. 30 credits, and a month of the partner's per-campaign cost, are never billed.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { grantCreditsOnPlanActivation } from "@/lib/credits/activation";
import { billingCycleKey } from "@/lib/credits/billing-cycle";
import { runBoostedCampaignCharges } from "@/lib/plan/boosted-campaign-billing";

const UID = "qa-cpb01-newpro";
const SIGNUP = new Date("2026-08-15T09:00:00.000Z");
const ACTIVATE = new Date("2026-09-20T10:00:00.000Z");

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

describe("credits-plans-billing-01: GRANT-FIRST must not starve a new subscriber's whole first period", () => {
  it("the activation grant lands on a period key the boosted sweep never asks for", async () => {
    const events = await prisma.creditCycleEvent.findMany({
      where: { userId: UID, kind: "GRANT" }, select: { cycleKey: true },
    });
    const containing = billingCycleKey({ createdAt: SIGNUP } as never, ACTIVATE);
    expect(containing).toBe("2026-09-15");
    expect(events.map((e) => e.cycleKey)).toEqual(["2026-10-15"]);
    // THE DEFECT: the only GRANT event is for a key the sweep will not look up today.
    expect(events.map((e) => e.cycleKey)).toContain(containing);
  });

  it("charges the chargeable second campaign on the very next sweep, not 25 days later", async () => {
    const tick = new Date("2026-09-21T03:20:00.000Z");
    const summary = await runBoostedCampaignCharges({ now: tick });
    const debits = await prisma.creditLedgerEntry.count({ where: { userId: UID, type: "DEBIT" } });
    expect({ deferred: summary.deferred, debits }).toEqual({ deferred: 0, debits: 1 });
  });

  it("does not run a boosted campaign free for 25 consecutive daily sweeps", async () => {
    let deferredDays = 0;
    for (let d = 0; d < 25; d++) {
      const tick = new Date(ACTIVATE.getTime() + d * 86_400_000);
      tick.setUTCHours(3, 20, 0, 0);
      const s = await runBoostedCampaignCharges({ now: tick });
      if (s.deferred > 0) deferredDays += 1;
    }
    expect(deferredDays).toBe(0);
  });
});
