/**
 * credits-plans-billing-06 — a recycled trial keeps its 27.5 credits, is told nothing, and
 * gets them back as spendable money the moment it subscribes.
 *
 * `lib/connected-account/trial-fingerprint.ts:120-129` drops the row to FREE, nulls
 * `trialEndsAt` and stamps `creatorTrialGrantedAt`, and never touches the CreditAccount.
 * Unlike `deactivatePro` (app/api/stripe/webhook/route.ts:420) it does not call
 * `notifyHeldCreditsOnUnmeteredPlan`, so nothing tells the creator their balance is frozen —
 * `GET /api/credits/balance` simply answers `{metered:false}` with no numbers.
 *
 * MEASURED in lane credits_plans_billing: 27.5 before, 27.5 after, zero notifications; then
 * subscribing to PRO produced a balance of 117.5 — the paid 90 plus the recycled trial's 27.5.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { grantTrialCredits, grantCreditsOnPlanActivation } from "@/lib/credits/activation";

const UID = "qa-cpb06-user";

async function wipe() {
  await prisma.notification.deleteMany({ where: { userId: UID } });
  await prisma.creditLedgerEntry.deleteMany({ where: { userId: UID } });
  await prisma.creditCycleEvent.deleteMany({ where: { userId: UID } });
  await prisma.creditAccount.deleteMany({ where: { userId: UID } });
  await prisma.user.deleteMany({ where: { id: UID } });
}

beforeAll(async () => {
  await wipe();
  await prisma.user.create({
    data: {
      id: UID, email: `${UID}@qa.ripple.local`, name: "CPB06", passwordHash: "x",
      emailVerified: true, onboardingCompleted: true, plan: "MAX",
      trialEndsAt: new Date(Date.now() + 6 * 86_400_000), createdAt: new Date(),
      isCreatorEnabled: true,
    },
  });
  await grantTrialCredits(UID);
});
afterAll(wipe);

describe("credits-plans-billing-06: recycling a trial must not leave money quietly held", () => {
  it("tells the creator their credits are held, the way deactivatePro does", async () => {
    const before = await prisma.notification.count({ where: { userId: UID } });
    // exactly the write trial-fingerprint.ts performs
    await prisma.user.update({
      where: { id: UID },
      data: { plan: "FREE", trialEndsAt: null, trialDecisionMade: true, creatorTrialGrantedAt: new Date() },
    });
    const after = await prisma.notification.count({ where: { userId: UID } });
    const balance = (
      await prisma.creditAccount.findUniqueOrThrow({ where: { userId: UID } })
    ).balanceCredits.toNumber();
    expect({ balance, notificationsAdded: after - before }).toEqual({ balance: 27.5, notificationsAdded: 1 });
  });

  it("does not hand the burned trial's 27.5 credits back when the recycled account subscribes", async () => {
    await prisma.user.update({
      where: { id: UID },
      data: { plan: "PRO", stripeCustomerId: "cus_qa_cpb06", stripeSubscriptionId: "sub_qa_cpb06" },
    });
    await grantCreditsOnPlanActivation(UID, new Date());
    const balance = (
      await prisma.creditAccount.findUniqueOrThrow({ where: { userId: UID } })
    ).balanceCredits.toNumber();
    // THE DEFECT: 117.5 — the paid 90 plus the recycled trial's 27.5.
    expect(balance).toBe(90);
  });
});
