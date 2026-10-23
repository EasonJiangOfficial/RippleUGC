/**
 * credits-plans-billing-06 — a recycled trial keeps its 27.5 credits and was told nothing.
 *
 * `lib/connected-account/trial-fingerprint.ts` drops the row to FREE, nulls `trialEndsAt`
 * and stamps `creatorTrialGrantedAt`, and never touches the CreditAccount. Unlike
 * `deactivatePro` (app/api/stripe/webhook/route.ts:420) it did not call
 * `notifyHeldCreditsOnUnmeteredPlan`, so nothing told the creator their balance was frozen —
 * `GET /api/credits/balance` simply answers `{metered:false}` with no numbers.
 *
 * MEASURED in lane credits_plans_billing: 27.5 before, 27.5 after, zero notifications; then
 * subscribing to PRO produced a balance of 117.5 — the paid 90 plus the recycled trial's 27.5.
 *
 * ⛳ TWO CHANGES IN THE FIX LANE (L-credits-plans-billing), both recorded here:
 *
 *   1. THE FIXTURE NOW DRIVES THE REAL FUNCTION. The hunt performed the recycle with a raw
 *      `prisma.user.update` standing in for `recordFingerprintAndEnforce`, which no change to
 *      that function could ever be observed by. It calls the function.
 *
 *   2. THE SECOND CASE IS AN OWNER QUESTION, NOT A DEFECT, AND IT IS PINNED AS SUCH. Credits
 *      SURVIVING a drop to an unmetered plan and becoming spendable again on upgrade is the
 *      documented, deliberate behaviour of the notice the fix now sends: "…credits stay on
 *      this account but cannot be spent on FREE. Upgrade to Pro or Max to use them again"
 *      (lib/stripe/held-credits-notify.ts). `deactivatePro` — an ORDINARY cancellation —
 *      produces the identical 27.5 + 90 on re-subscribe. So 117.5 is not this path's bug; the
 *      open question is whether an ANTI-ABUSE revocation should also confiscate, and it cannot
 *      be answered without a rule separating an unspent trial grant from purchased top-ups.
 *      Raised for the owner; until they rule, this pins today's behaviour so a silent change
 *      to it cannot land unnoticed.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { grantTrialCredits, grantCreditsOnPlanActivation } from "@/lib/credits/activation";
import { TRIAL_CREDIT_GRANT } from "@/lib/credits/trial-grant";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import { recordFingerprintAndEnforce } from "@/lib/connected-account/trial-fingerprint";

const UID = "qa-cpb06-user";
const ORIGINAL_UID = "qa-cpb06-original";
const PLATFORM = "TIKTOK" as const;
const PLATFORM_USER_ID = "qa-cpb06-open-id";

async function wipe() {
  await prisma.socialAccountFingerprint.deleteMany({
    where: { platform: PLATFORM, platformUserId: PLATFORM_USER_ID },
  });
  for (const id of [UID, ORIGINAL_UID]) {
    await prisma.notification.deleteMany({ where: { userId: id } });
    await prisma.creditLedgerEntry.deleteMany({ where: { userId: id } });
    await prisma.creditCycleEvent.deleteMany({ where: { userId: id } });
    await prisma.creditAccount.deleteMany({ where: { userId: id } });
    await prisma.user.deleteMany({ where: { id } });
  }
}

beforeAll(async () => {
  await wipe();
  // The ORIGINAL owner of the social account: not a paying subscriber, which is
  // what makes the reconnect below a recycle rather than a legitimate transfer.
  await prisma.user.create({
    data: {
      id: ORIGINAL_UID, email: `${ORIGINAL_UID}@qa.ripple.local`, name: "CPB06 orig",
      passwordHash: "x", emailVerified: true, onboardingCompleted: true, plan: "FREE",
      createdAt: new Date(), isCreatorEnabled: true,
    },
  });
  await prisma.socialAccountFingerprint.create({
    data: { platform: PLATFORM, platformUserId: PLATFORM_USER_ID, firstUserId: ORIGINAL_UID },
  });
  // The RECYCLING account: a fresh MAX trial, funded.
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

    const res = await recordFingerprintAndEnforce({
      platform: PLATFORM, platformUserId: PLATFORM_USER_ID, userId: UID,
    });
    expect(res.recycled).toBe(true);

    const after = await prisma.notification.count({ where: { userId: UID } });
    const user = await prisma.user.findUniqueOrThrow({ where: { id: UID } });
    const balance = (
      await prisma.creditAccount.findUniqueOrThrow({ where: { userId: UID } })
    ).balanceCredits.toNumber();

    expect({
      plan: user.plan,
      trialEndsAt: user.trialEndsAt,
      balance,
      notificationsAdded: after - before,
      // ⚠️ MEASURED at 27.5, the grant while the 2026-08-31 ruling said three
      // platforms. The owner corrected that on 2026-09-06 ("5 boosted posts
      // across 4 platforms"), so the grant is 30 — the DEFECT this case pins
      // is that the balance survives the recycle at all, whatever its size,
      // so it reads the constant rather than either literal.
    }).toEqual({
      plan: "FREE",
      trialEndsAt: null,
      balance: TRIAL_CREDIT_GRANT,
      notificationsAdded: 1,
    });
  });

  it("does not re-notify when the same recycled social is reconnected", async () => {
    const before = await prisma.notification.count({ where: { userId: UID } });
    await recordFingerprintAndEnforce({
      platform: PLATFORM, platformUserId: PLATFORM_USER_ID, userId: UID,
    });
    const after = await prisma.notification.count({ where: { userId: UID } });
    expect(after - before).toBe(0);
  });

  it("⚠️ OWNER QUESTION — the held credits still return on upgrade, as every downgrade's do", async () => {
    await prisma.user.update({
      where: { id: UID },
      data: { plan: "PRO", stripeCustomerId: "cus_qa_cpb06", stripeSubscriptionId: "sub_qa_cpb06" },
    });
    await grantCreditsOnPlanActivation(UID, new Date());
    const balance = (
      await prisma.creditAccount.findUniqueOrThrow({ where: { userId: UID } })
    ).balanceCredits.toNumber();
    // 76 = PRO's paid 56 + the 20-credit trial grant held through the downgrade
    // (2026-10-21 allotments; was 90 + 30 = 120). Identical to what an ordinary
    // cancel-then-resubscribe produces, and exactly what the held-credits notice
    // promises. Confiscating instead is an owner ruling this lane did not make.
    expect(balance).toBe(MONTHLY_CREDIT_ALLOTMENT.PRO + TRIAL_CREDIT_GRANT);
    expect(balance).toBe(76);
  });
});
