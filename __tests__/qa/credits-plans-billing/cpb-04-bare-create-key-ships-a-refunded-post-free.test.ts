/**
 * credits-plans-billing-04 — the create-time charge uses the BARE key, so a post that was
 * charged and then fully refunded is re-created for free.
 *
 * Every other premium-post charge site takes its key from `premiumPostChargeState`
 * (lib/scheduling/hooks.ts:707-731), which appends `@r<alreadyRefunded>` precisely so a
 * charge→refund→recharge cycle mints a FRESH key. `recordScheduledPostsCreated`
 * (lib/scheduling/hooks.ts:861) passes `scheduledPostChargeKey(postId)` instead — the bare
 * one — so `debitCreditsInTx` finds the ORIGINAL entry, the payload matches, and it returns
 * `ok:true, duplicate:true`. The caller proceeds and the row goes out unpaid.
 *
 * MEASURED in lane credits_plans_billing: charge 2.0 for a 4-platform post, full refund via
 * the `:unplaceable-refund` key, then re-enter the create path with the bare key →
 * `duplicate:true` and the balance back at its pre-charge value.
 *
 * ⚠️ REACHABILITY NOT PROVEN. Every live create path mints a fresh cuid, so this needs a
 * re-creation that reuses an id. The guard is worth having regardless: it is the ONE charge
 * site that does not use the refund-aware key, and the asymmetry is invisible.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { postCreditEntryInTx } from "@/lib/credits/ledger";
import { getOrCreateCreditAccount } from "@/lib/credits/account";
import { debitCredits } from "@/lib/credits/debit";
import { refundCredits } from "@/lib/credits/refund";
import { scheduledPostChargeKey } from "@/lib/scheduling/hooks";

const UID = "qa-cpb04-user";
const POST_ID = "qa-cpb04-post";

async function wipe() {
  await prisma.creditLedgerEntry.deleteMany({ where: { userId: UID } });
  await prisma.creditCycleEvent.deleteMany({ where: { userId: UID } });
  await prisma.creditAccount.deleteMany({ where: { userId: UID } });
  await prisma.user.deleteMany({ where: { id: UID } });
}

beforeAll(async () => {
  await wipe();
  await prisma.user.create({
    data: {
      id: UID, email: `${UID}@qa.ripple.local`, name: "CPB04", passwordHash: "x",
      emailVerified: true, onboardingCompleted: true, plan: "PRO",
      createdAt: new Date("2026-03-05T10:00:00Z"), isCreatorEnabled: true,
    },
  });
  const acct = await getOrCreateCreditAccount(UID);
  await prisma.$transaction(async (tx) => {
    await postCreditEntryInTx(tx as never, {
      creditAccountId: acct.id, type: "GRANT", amountCredits: 100,
      idempotencyKey: `qa-cpb04-seed:${acct.id}`, memo: "seed",
    });
  });
});
afterAll(wipe);

describe("credits-plans-billing-04: the create-time charge must use the refund-aware key", () => {
  it("charges again when a fully refunded post id re-enters the create path", async () => {
    const bare = scheduledPostChargeKey(POST_ID);

    const first = await debitCredits({
      userId: UID, plan: "PRO", action: "PREMIUM_POST", unitCount: 4,
      refType: "SCHEDULED_POST", refId: POST_ID, idempotencyKey: bare,
    });
    expect(first.ok).toBe(true);

    await refundCredits({
      userId: UID, refType: "SCHEDULED_POST", refId: POST_ID,
      idempotencyKey: `${bare}:unplaceable-refund`,
    });

    // Re-enter recordScheduledPostsCreated's charge exactly as it is written today.
    const second = await debitCredits({
      userId: UID, plan: "PRO", action: "PREMIUM_POST", unitCount: 4,
      refType: "SCHEDULED_POST", refId: POST_ID, idempotencyKey: bare,
    });
    const balance = (
      await prisma.creditAccount.findUniqueOrThrow({ where: { userId: UID } })
    ).balanceCredits.toNumber();

    // THE DEFECT: duplicate:true and the balance untouched — the post ships free.
    expect({ duplicate: (second as { duplicate?: boolean }).duplicate, balance }).toEqual({
      duplicate: false, balance: 98,
    });
  });
});
