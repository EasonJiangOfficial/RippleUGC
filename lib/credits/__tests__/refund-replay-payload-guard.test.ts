/**
 * `refundCredits`'s idempotency replay must verify WHAT IT IS ACKING.
 *
 * Guard 1 in lib/credits/refund.ts used to ack on `existing &&
 * existing.creditAccountId === account.id` alone, so a call whose key already
 * existed on the account came back `{ok:true, duplicate:true, refundedCredits:
 * <that entry's amount>}` — a different amount, a different reference, or an
 * entry that was not a REFUND at all. The ledger stayed correct (guard 2, the
 * per-reference bound, still held) but the number the caller shows the creator
 * did not: `lib/review-link/cancel.ts` and `lib/editor/requests.ts` both report
 * `refundedCredits` back to them.
 *
 * `debitCreditsInTx` has done the four-field comparison for exactly this
 * situation since the premium-post seam landed, and fails closed. These cases
 * pin the same rule on the refund path.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

// Same hoisted-holder + Proxy idiom as lib/credits/__tests__/refund.test.ts:
// `vi.mock` is hoisted above every top-level const, so the factory cannot close
// over the fake directly.
const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

import { createFakePrisma } from "@/lib/credits/__tests__/fake-prisma";

const fp = createFakePrisma();
holder.current = fp.client;

import { debitCredits } from "@/lib/credits/debit";
import { refundCredits } from "@/lib/credits/refund";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { postCreditEntry } from "@/lib/credits/ledger";
import { getOrCreateCreditAccount } from "@/lib/credits/account";
import { IdempotencyPayloadMismatchError } from "@/lib/credits/errors";

beforeEach(() => {
  fp.reset();
});

const REF = { refType: "EDIT_JOB", refId: "job_1" } as const;

/** 10 granted, one EDIT charged (4 credits) → 6 held, 4 refundable. */
async function fundAndCharge() {
  const account = await getOrCreateCreditAccount("u1");
  await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 10 });
  await debitCredits({
    userId: "u1",
    plan: "PRO",
    action: "EDIT",
    ...REF,
    idempotencyKey: "charge",
  });
  return account;
}

describe("refundCredits — a replay under a known key fails closed on a different payload", () => {
  it("refuses a replay that asks for a DIFFERENT amount instead of reporting the first one", async () => {
    await fundAndCharge();
    const first = await refundCredits({
      userId: "u1",
      ...REF,
      credits: 0.5,
      idempotencyKey: "refund-1",
    });
    expect(first.ok).toBe(true);

    // Asked for 2 under the key that refunded 0.5. It is not a retry.
    await expect(
      refundCredits({ userId: "u1", ...REF, credits: 2, idempotencyKey: "refund-1" }),
    ).rejects.toBeInstanceOf(IdempotencyPayloadMismatchError);
  });

  it("refuses to ack an ADJUSTMENT as though it were this reference's refund", async () => {
    const account = await fundAndCharge();
    await postCreditEntry({
      creditAccountId: account.id,
      type: "ADJUSTMENT",
      amountCredits: 3,
      idempotencyKey: "an-adjustment",
      createdById: "admin_1",
      memo: "an unrelated admin correction",
    });

    await expect(
      refundCredits({ userId: "u1", ...REF, credits: 1, idempotencyKey: "an-adjustment" }),
    ).rejects.toBeInstanceOf(IdempotencyPayloadMismatchError);
  });

  it("refuses a replay carrying a DIFFERENT reference", async () => {
    await fundAndCharge();
    await refundCredits({ userId: "u1", ...REF, credits: 1, idempotencyKey: "refund-1" });

    await expect(
      refundCredits({
        userId: "u1",
        refType: "EDIT_JOB",
        refId: "job_2",
        credits: 1,
        idempotencyKey: "refund-1",
      }),
    ).rejects.toBeInstanceOf(IdempotencyPayloadMismatchError);
  });

  it("still acks a GENUINE retry — identical payload, one entry, the real amount", async () => {
    await fundAndCharge();
    const first = await refundCredits({
      userId: "u1",
      ...REF,
      credits: 1,
      idempotencyKey: "refund-1",
    });
    const replay = await refundCredits({
      userId: "u1",
      ...REF,
      credits: 1,
      idempotencyKey: "refund-1",
    });
    expect(replay.ok).toBe(true);
    if (!replay.ok || !first.ok) throw new Error("unreachable");
    expect(replay.duplicate).toBe(true);
    expect(replay.refundedCredits).toBe(1);
    expect(replay.entryId).toBe(first.entryId);
  });

  it("still acks a retry that OMITS credits — the remainder is 0 precisely because it worked", async () => {
    await fundAndCharge();
    const first = await refundCredits({ userId: "u1", ...REF, idempotencyKey: "refund-all" });
    const replay = await refundCredits({ userId: "u1", ...REF, idempotencyKey: "refund-all" });
    expect(replay.ok).toBe(true);
    if (!replay.ok || !first.ok) throw new Error("unreachable");
    expect(replay.duplicate).toBe(true);
    expect(replay.refundedCredits).toBe(4);
    expect(replay.entryId).toBe(first.entryId);
  });
});
