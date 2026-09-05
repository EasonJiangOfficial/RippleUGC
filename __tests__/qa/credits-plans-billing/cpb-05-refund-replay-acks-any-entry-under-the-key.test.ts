/**
 * credits-plans-billing-05 — `refundCredits`'s replay ack checks NOTHING about the entry it
 * acks: not the amount, not the reference, not even that it is a REFUND.
 *
 * `lib/credits/refund.ts:162-174` returns `{ok:true, duplicate:true, refundedCredits:
 * existing.amountCredits}` for ANY ledger entry carrying that idempotency key on that
 * account. `debitCreditsInTx` compares four fields for the same situation
 * (lib/credits/debit.ts:267-277) and fails closed; refund does not.
 *
 * MEASURED in lane credits_plans_billing:
 *   · same key, different amount — asked for 2, told "refundedCredits: 0.5";
 *   · a key belonging to an admin ADJUSTMENT of +3 — the refund call returned
 *     {"ok":true,"duplicate":true,"refundedCredits":3}.
 * The ledger is unharmed (the per-reference bound still holds), but that number is what
 * `lib/review-link/cancel.ts:186` and `lib/editor/requests.ts:2833` tell the creator came back.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { postCreditEntryInTx } from "@/lib/credits/ledger";
import { getOrCreateCreditAccount } from "@/lib/credits/account";
import { debitCredits } from "@/lib/credits/debit";
import { refundCredits } from "@/lib/credits/refund";

const UID = "qa-cpb05-user";

async function wipe() {
  await prisma.creditLedgerEntry.deleteMany({ where: { userId: UID } });
  await prisma.creditCycleEvent.deleteMany({ where: { userId: UID } });
  await prisma.creditAccount.deleteMany({ where: { userId: UID } });
  await prisma.user.deleteMany({ where: { id: UID } });
}

let acctId = "";
beforeAll(async () => {
  await wipe();
  await prisma.user.create({
    data: {
      id: UID, email: `${UID}@qa.ripple.local`, name: "CPB05", passwordHash: "x",
      emailVerified: true, onboardingCompleted: true, plan: "PRO",
      createdAt: new Date("2026-03-05T10:00:00Z"), isCreatorEnabled: true,
    },
  });
  const acct = await getOrCreateCreditAccount(UID);
  acctId = acct.id;
  await prisma.$transaction(async (tx) => {
    await postCreditEntryInTx(tx as never, {
      creditAccountId: acct.id, type: "GRANT", amountCredits: 100,
      idempotencyKey: `qa-cpb05-seed:${acct.id}`, memo: "seed",
    });
  });
  await debitCredits({
    userId: UID, plan: "PRO", action: "PREMIUM_POST", unitCount: 4,
    refType: "SCHEDULED_POST", refId: "cpb05", idempotencyKey: "cpb05-charge",
  });
});
afterAll(wipe);

describe("credits-plans-billing-05: a refund replay must verify what it is acking", () => {
  it("does not report the first amount when a different amount is asked for", async () => {
    await refundCredits({
      userId: UID, refType: "SCHEDULED_POST", refId: "cpb05", credits: 0.5,
      idempotencyKey: "cpb05-refund",
    });
    const replay = await refundCredits({
      userId: UID, refType: "SCHEDULED_POST", refId: "cpb05", credits: 2,
      idempotencyKey: "cpb05-refund",
    });
    // THE DEFECT: ok:true reporting 0.5 for a call that asked for 2.
    expect(replay).not.toMatchObject({ ok: true, duplicate: true, refundedCredits: 0.5 });
  });

  it("does not ack an ADJUSTMENT as though it were this reference's refund", async () => {
    await prisma.$transaction(async (tx) => {
      await postCreditEntryInTx(tx as never, {
        creditAccountId: acctId, type: "ADJUSTMENT", amountCredits: 3,
        idempotencyKey: "cpb05-adjustment", createdById: "qa-user-admin",
        memo: "an unrelated admin correction",
      });
    });
    const res = await refundCredits({
      userId: UID, refType: "SCHEDULED_POST", refId: "cpb05", credits: 1,
      idempotencyKey: "cpb05-adjustment",
    });
    // THE DEFECT: it reports 3 credits refunded for an entry that is not a REFUND at all.
    expect(res).not.toMatchObject({ ok: true, duplicate: true, refundedCredits: 3 });
  });
});
