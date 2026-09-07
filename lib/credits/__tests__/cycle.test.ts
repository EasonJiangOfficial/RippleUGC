/**
 * `grantCycleCredits` (lib/credits/cycle.ts) — the monthly allotment — plus the
 * OPERATOR-ONLY `expireCycleCredits` capability.
 *
 * ⚠️ 2026-07-31 — CREDITS ROLL OVER, REVERSING OWNER SPEC Q2 ("Monthly
 * allotment + top-ups, unused expire"). Nothing expires at a cycle boundary; the
 * balance accumulates, purchased TOPUP credits included. `expireCycleCredits`
 * survives ONLY as a hand-invoked support action (fraud, chargeback, closure)
 * and has no scheduled caller — the boundary-level proof of that lives in
 * __tests__/cycle-driver.test.ts.
 *
 * The grant is driven by a CRON, so it must be idempotent per (user, cycle): a
 * retried, redelivered or overlapping tick must never double-grant. That
 * guarantee is structural — CreditCycleEvent carries a UNIQUE
 * (creditAccountId, cycleKey, kind) — not merely a matter of the caller choosing
 * a good idempotency key. Removing expiry made it MORE important, not less:
 * there is no longer an end-of-cycle sweep to wash a double-grant away, so an
 * over-grant is permanent.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

// vi.mock is HOISTED above every top-level const, so the factory cannot close
// over a `const fp` — it would read it before initialization. Same fix as
// lib/escrow/__tests__/ledger.test.ts: a hoisted holder plus a Proxy that
// re-reads `holder.current` on EVERY property access, so the production
// module can capture `prisma` at import time while the fake is swapped in
// afterwards. The fake's methods close over their Maps and never use `this`,
// so calling them through the Proxy is safe.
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

import { grantCycleCredits, expireCycleCredits } from "@/lib/credits/cycle";
import { debitCredits } from "@/lib/credits/debit";
import { assertCreditInvariant, postCreditEntry } from "@/lib/credits/ledger";
import { getOrCreateCreditAccount } from "@/lib/credits/account";
import { InsufficientCreditsError, InvalidCreditEntryError } from "@/lib/credits/errors";
import { priceCredits } from "@/lib/credits/rates";

/** A purchased top-up, as the Stripe webhook would post it. */
async function purchaseTopUp(userId: string, credits: number, key: string) {
  const account = await getOrCreateCreditAccount(userId);
  return postCreditEntry({
    creditAccountId: account.id,
    type: "TOPUP",
    amountCredits: credits,
    refType: "STRIPE_TOPUP",
    refId: key,
    idempotencyKey: key,
  });
}

beforeEach(() => {
  fp.reset();
});

describe("grantCycleCredits — the monthly allotment", () => {
  it("creates the account on first grant and credits the balance", async () => {
    const res = await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 30 });
    expect(res.duplicate).toBe(false);
    expect(res.grantedCredits).toBe(30);
    expect(res.balanceCredits).toBe(30);
    expect(fp.accounts.size).toBe(1);
  });

  it("records the cycle on the account and the entry", async () => {
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 30 });
    const acct = await fp.client.creditAccount.findUnique({ where: { userId: "u1" } });
    expect(acct!.currentCycleKey).toBe("2026-07");
    const entry = [...fp.ledgerEntries.values()].find((e) => e.type === "GRANT")!;
    expect(entry.cycleKey).toBe("2026-07");
  });

  it("A RETRIED CRON DOES NOT DOUBLE-GRANT (same key)", async () => {
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 30 });
    const again = await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 30 });

    expect(again.duplicate).toBe(true);
    expect(again.balanceCredits).toBe(30);
    expect([...fp.ledgerEntries.values()].filter((e) => e.type === "GRANT")).toHaveLength(1);
    expect(fp.cycleEvents.size).toBe(1);
  });

  it("A RETRIED CRON THAT INVENTED A FRESH IDEMPOTENCY KEY STILL DOES NOT DOUBLE-GRANT", async () => {
    // The structural guard. A cron redeployed with a new attempt id, or a
    // second worker racing the first, would defeat key-based dedupe alone.
    await grantCycleCredits({
      userId: "u1",
      plan: "PRO",
      cycleKey: "2026-07",
      credits: 30,
      idempotencyKey: "attempt-1",
    });
    const again = await grantCycleCredits({
      userId: "u1",
      plan: "PRO",
      cycleKey: "2026-07",
      credits: 30,
      idempotencyKey: "attempt-2-totally-different",
    });

    expect(again.duplicate).toBe(true);
    expect(again.balanceCredits).toBe(30);
    expect([...fp.ledgerEntries.values()].filter((e) => e.type === "GRANT")).toHaveLength(1);
  });

  it("a DIFFERENT amount for an already-granted cycle is still refused as a duplicate (no top-up by re-grant)", async () => {
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 30 });
    const again = await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 500 });
    expect(again.duplicate).toBe(true);
    expect(again.balanceCredits).toBe(30);
  });

  it("grants a DIFFERENT cycle normally (the guard is per cycle, not per account)", async () => {
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 30 });
    const next = await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-08", credits: 30 });
    expect(next.duplicate).toBe(false);
    expect(next.balanceCredits).toBe(60);
  });

  it("grants two DIFFERENT users the same cycle independently", async () => {
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 30 });
    const other = await grantCycleCredits({ userId: "u2", plan: "PRO", cycleKey: "2026-07", credits: 10 });
    expect(other.duplicate).toBe(false);
    expect(other.balanceCredits).toBe(10);
  });

  it("rejects a non-positive or non-half-credit allotment", async () => {
    // ⬅️ UPDATED 2026-08-12: 1.5 used to be rejected as "fractional". The
    // trial grant is now itself a half-credit amount (22.5 — see
    // lib/credits/trial-grant.ts), so a whole-number-only guard would reject
    // its own operator override. What is still rejected is a NON-half-credit
    // fraction (0.3 is not a multiple of 0.5) — proven separately below.
    await expect(
      grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 0 }),
    ).rejects.toThrow(InvalidCreditEntryError);
    await expect(
      grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: -5 }),
    ).rejects.toThrow(InvalidCreditEntryError);
    await expect(
      grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 0.3 }),
    ).rejects.toThrow(InvalidCreditEntryError);
  });

  it("accepts a half-credit allotment override (an operator grant can be fractional now)", async () => {
    const res = await grantCycleCredits({
      userId: "u1",
      plan: "PRO",
      cycleKey: "2026-07",
      credits: 1.5,
    });
    expect(res.skipped).toBe(false);
    if (res.skipped) throw new Error("unreachable");
    expect(res.grantedCredits).toBe(1.5);
    expect(res.balanceCredits).toBe(1.5);
  });

  it("rejects an empty cycleKey (a cycle event must name its cycle)", async () => {
    await expect(
      grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "", credits: 10 }),
    ).rejects.toThrow(InvalidCreditEntryError);
  });

  it("a fractional creditsApplied round-trips EXACTLY through CreditCycleEvent's write and read (Decimal, not Int, since 2026-08-15)", async () => {
    // The WRITE: an operator-override grant of a genuine half-credit amount,
    // same as the trial grant (22.5) or any PREMIUM_POST-derived allotment.
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 1.5 });
    // The READ: the duplicate path loads the row BACK via
    // `creditCycleEvent.findUnique` — exactly the round trip a retried cron
    // exercises. Before creditsApplied was `Decimal` this column truncated a
    // fractional value toward zero at the database (empirically verified,
    // see prisma/migrations/20260815090000_credit_cycle_event_decimal); 1.5
    // would have come back as 1.
    const again = await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 1.5 });
    expect(again.duplicate).toBe(true);
    expect(again.grantedCredits).toBe(1.5);
    expect(typeof again.grantedCredits).toBe("number");
  });
});

describe("CREDITS ROLL OVER — the engine level (reverses spec Q2, 2026-07-31)", () => {
  it("consecutive cycle grants ACCUMULATE — the balance is never reset", async () => {
    // ⚠️ MUTATION SENTINEL FOR THE REVERSAL. Re-introduce any per-cycle sweep,
    // at any layer, and this is the first thing that fails.
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 100 });
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-08", credits: 100 });
    const third = await grantCycleCredits({
      userId: "u1",
      plan: "PRO",
      cycleKey: "2026-09",
      credits: 100,
    });

    expect(third.balanceCredits).toBe(300);
    // And it got there WITHOUT any EXPIRY entry existing.
    expect([...fp.ledgerEntries.values()].filter((e) => e.type === "EXPIRY")).toHaveLength(0);
  });

  it("UNSPENT credits carry forward alongside the next allotment", async () => {
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 30 });
    await debitCredits({
      userId: "u1",
      plan: "PRO",
      action: "PREMIUM_POST",
      refType: "SCHEDULED_POST_GROUP",
      refId: "g1",
      idempotencyKey: "d1",
    });
    // 30 granted − one premium post (2 credits at rate table v2) = 28 left over.
    const next = await grantCycleCredits({
      userId: "u1",
      plan: "PRO",
      cycleKey: "2026-08",
      credits: 30,
    });
    expect(next.balanceCredits).toBe(60 - priceCredits("PREMIUM_POST"));
  });

  it("PURCHASED (TOPUP) credits roll over too — the owner was explicit", async () => {
    // Top-ups are NOT treated differently at a boundary, because the boundary
    // does not touch the balance at all. A future rollover cap that spared
    // purchased credits would need dated buckets; there are none.
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 100 });
    await purchaseTopUp("u1", 250, "stripe-topup-1");
    expect((await grantCycleCredits({
      userId: "u1",
      plan: "PRO",
      cycleKey: "2026-08",
      credits: 100,
    })).balanceCredits).toBe(450);

    const acct = await fp.client.creditAccount.findUnique({ where: { userId: "u1" } });
    // GRANT + TOPUP both still roll into lifetimeGranted (ledger.ts:75) —
    // rollover changed expiry only, not the rollup semantics.
    expect(acct!.lifetimeGrantedCredits.toNumber()).toBe(450);
  });

  it("the cached balance still equals the entry sum after several boundaries", async () => {
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 100 });
    await purchaseTopUp("u1", 20, "t1");
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-08", credits: 100 });
    await debitCredits({
      userId: "u1",
      plan: "PRO",
      action: "EDIT",
      refType: "EDIT_JOB",
      refId: "j1",
      idempotencyKey: "d1",
    });
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-09", credits: 100 });

    const accountId = [...fp.accounts.keys()][0];
    const derived = await assertCreditInvariant(accountId);
    expect(derived.balanceCredits).toBe(316); // 100 + 20 + 100 − 4 + 100
  });

  it("A RETRIED BOUNDARY STILL DOES NOT DOUBLE-GRANT — now permanently, not until the next sweep", async () => {
    // The reversal raised the stakes on the idempotency guard: an accidental
    // second allotment used to be washed away at cycle end. Now it is forever.
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 100 });
    await grantCycleCredits({
      userId: "u1",
      plan: "PRO",
      cycleKey: "2026-07",
      idempotencyKey: "a-brand-new-attempt-id",
      credits: 100,
    });
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-08", credits: 100 });

    const acct = await fp.client.creditAccount.findUnique({ where: { userId: "u1" } });
    expect(acct!.balanceCredits.toNumber()).toBe(200); // NOT 300
  });

  it("A ROLLED-OVER BALANCE STILL CANNOT GO NEGATIVE", async () => {
    // No-overdraft is unchanged by the reversal: the ledger refuses any write
    // that would take the balance below zero, however the balance was built up.
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 1 });
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-08", credits: 1 });
    const accountId = [...fp.accounts.keys()][0];

    await expect(
      postCreditEntry({
        creditAccountId: accountId,
        type: "DEBIT",
        amountCredits: -3,
        idempotencyKey: "overdraft",
      }),
    ).rejects.toThrow(InsufficientCreditsError);

    const acct = await fp.client.creditAccount.findUnique({ where: { userId: "u1" } });
    expect(acct!.balanceCredits.toNumber()).toBe(2);
  });
});

describe("expireCycleCredits — the OPERATOR capability, never the cycle policy", () => {
  // ⚠️ THESE TESTS DO NOT DESCRIBE CYCLE BEHAVIOUR. As of 2026-07-31 nothing
  // calls this on a schedule; it is the hand-invoked support action for fraud,
  // chargebacks and account closure. What is pinned here is that the MECHANISM
  // still works — idempotent, ledger-correct, account-provisioning-free — so
  // that nobody has to rebuild it under incident pressure. That a cycle boundary
  // never reaches it is proven in __tests__/cycle-driver.test.ts.
  it("sweeps the whole remaining balance to zero when an operator invokes it", async () => {
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 30 });
    await debitCredits({
      userId: "u1",
      plan: "PRO",
      action: "PREMIUM_POST",
      refType: "SCHEDULED_POST_GROUP",
      refId: "g1",
      idempotencyKey: "d1",
    });
    const res = await expireCycleCredits({ userId: "u1", cycleKey: "2026-07" });
    expect(res.duplicate).toBe(false);
    expect(res.expiredCredits).toBe(30 - priceCredits("PREMIUM_POST"));
    expect(res.balanceCredits).toBe(0);
  });

  it("a fractional expiredCredits round-trips EXACTLY through CreditCycleEvent's write and read (Decimal, not Int, since 2026-08-15)", async () => {
    // A genuinely fractional balance (30 - 0.5 PREMIUM_POST), same setup as
    // "sweeps the whole remaining balance to zero" above.
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 30 });
    await debitCredits({
      userId: "u1",
      plan: "PRO",
      action: "PREMIUM_POST",
      refType: "SCHEDULED_POST_GROUP",
      refId: "g1",
      idempotencyKey: "d1",
    });
    const expectedFractional = 30 - priceCredits("PREMIUM_POST");
    expect(expectedFractional % 1).not.toBe(0); // sanity: this really is fractional
    // The WRITE.
    await expireCycleCredits({ userId: "u1", cycleKey: "2026-07" });
    // The READ: the duplicate path loads the row BACK via
    // `creditCycleEvent.findUnique`. Before creditsApplied was `Decimal` this
    // column truncated a fractional value toward zero at the database
    // (empirically verified — see
    // prisma/migrations/20260815090000_credit_cycle_event_decimal).
    const again = await expireCycleCredits({ userId: "u1", cycleKey: "2026-07" });
    expect(again.duplicate).toBe(true);
    expect(again.expiredCredits).toBe(expectedFractional);
    expect(typeof again.expiredCredits).toBe("number");
  });

  it("expires as a real negative EXPIRY entry, NOT a direct write to the cached balance", async () => {
    // This is what keeps reconciliation a single aggregate with no
    // cycle-scoping. If expiry reset the column instead, the cached balance
    // would permanently disagree with the entry sum.
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 30 });
    await expireCycleCredits({ userId: "u1", cycleKey: "2026-07" });
    const entry = [...fp.ledgerEntries.values()].find((e) => e.type === "EXPIRY")!;
    expect(entry.amountCredits).toBe(-30);
    expect(entry.cycleKey).toBe("2026-07");
    const accountId = [...fp.accounts.keys()][0];
    await assertCreditInvariant(accountId);
  });

  it("EXPIRY CANNOT BE APPLIED TWICE (same key)", async () => {
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 30 });
    await expireCycleCredits({ userId: "u1", cycleKey: "2026-07" });
    const again = await expireCycleCredits({ userId: "u1", cycleKey: "2026-07" });

    expect(again.duplicate).toBe(true);
    expect(again.expiredCredits).toBe(30); // reports the ORIGINAL sweep
    expect([...fp.ledgerEntries.values()].filter((e) => e.type === "EXPIRY")).toHaveLength(1);
  });

  it("EXPIRY CANNOT BE APPLIED TWICE EVEN WITH A FRESH IDEMPOTENCY KEY", async () => {
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 30 });
    await expireCycleCredits({ userId: "u1", cycleKey: "2026-07", idempotencyKey: "try-1" });
    const again = await expireCycleCredits({
      userId: "u1",
      cycleKey: "2026-07",
      idempotencyKey: "try-2",
    });
    expect(again.duplicate).toBe(true);
    expect([...fp.ledgerEntries.values()].filter((e) => e.type === "EXPIRY")).toHaveLength(1);
  });

  it("A ZERO-BALANCE EXPIRY STILL RECORDS THAT IT RAN — so a late retry cannot eat the NEXT cycle's fresh grant", async () => {
    // THE subtle bug this design exists to prevent. Expiring an already-empty
    // balance posts NO ledger entry (a zero-amount entry is never appended). If
    // that fact were not recorded, a retry of expire("2026-07") arriving AFTER
    // 2026-08 was granted would sweep 2026-08's balance under 2026-07's name.
    await getOrCreateCreditAccount("u1");
    const first = await expireCycleCredits({ userId: "u1", cycleKey: "2026-07" });
    expect(first.duplicate).toBe(false);
    expect(first.expiredCredits).toBe(0);
    expect([...fp.ledgerEntries.values()].filter((e) => e.type === "EXPIRY")).toHaveLength(0);
    // The event row is the durable evidence.
    expect(fp.cycleEvents.size).toBe(1);

    // The next cycle is granted...
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-08", credits: 50 });

    // ...and the LATE RETRY of the previous cycle's expiry must be a no-op.
    const late = await expireCycleCredits({ userId: "u1", cycleKey: "2026-07" });
    expect(late.duplicate).toBe(true);
    expect(late.expiredCredits).toBe(0);

    const acct = await fp.client.creditAccount.findUnique({ where: { userId: "u1" } });
    expect(acct!.balanceCredits.toNumber()).toBe(50); // UNTOUCHED
  });

  it("two separate operator actions on the same account are independent (the key namespaces them)", async () => {
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 10 });
    await expireCycleCredits({ userId: "u1", cycleKey: "2026-07" });
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-08", credits: 20 });
    const res = await expireCycleCredits({ userId: "u1", cycleKey: "2026-08" });
    expect(res.duplicate).toBe(false);
    expect(res.expiredCredits).toBe(20);
    expect(res.balanceCredits).toBe(0);
  });

  it("GRANT and EXPIRY are independent kinds for the same cycle", async () => {
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 10 });
    const res = await expireCycleCredits({ userId: "u1", cycleKey: "2026-07" });
    expect(res.duplicate).toBe(false);
    expect(fp.cycleEvents.size).toBe(2);
  });

  it("is a no-op for a user with no credit account at all", async () => {
    const res = await expireCycleCredits({ userId: "never-existed", cycleKey: "2026-07" });
    expect(res.expiredCredits).toBe(0);
    expect(res.balanceCredits).toBe(0);
  });
});

describe("cycle events — an account reconciles across an operator expiry too", () => {
  it("grant -> spend -> OPERATOR expire -> grant leaves the cache equal to the entry sum at every step", async () => {
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 10 });
    const accountId = [...fp.accounts.keys()][0];
    await assertCreditInvariant(accountId);

    await debitCredits({
      userId: "u1",
      plan: "PRO",
      action: "EDIT",
      refType: "EDIT_JOB",
      refId: "j",
      idempotencyKey: "d",
    });
    await assertCreditInvariant(accountId);

    await expireCycleCredits({ userId: "u1", cycleKey: "2026-07" });
    await assertCreditInvariant(accountId);

    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-08", credits: 10 });
    const derived = await assertCreditInvariant(accountId);
    expect(derived.balanceCredits).toBe(10);
  });
});
