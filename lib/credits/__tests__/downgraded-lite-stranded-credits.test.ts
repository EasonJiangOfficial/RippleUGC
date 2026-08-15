/**
 * ═══ A DOWNGRADE STRANDS MONEY, AND AN ADMIN MUST BE ABLE TO FIX IT ════════
 *
 * A PRO creator buys credits (1 credit = $1, real money), then moves to LITE.
 * LITE is outside the credit system, so `isCreditMeteredUser` is false and the
 * balance becomes unspendable. That much is the PRODUCT RULE and it stays.
 *
 * What was NOT the rule is that the balance also became UNFIXABLE. The
 * holdability gate in `postManualCreditAdjustment` ran before the SIGN of the
 * adjustment was known, so it refused a corrective DEDUCTION for exactly the
 * same reason it refused a grant. The creator had paid, held credits they
 * could not spend, and no operator could move that number in either direction.
 *
 * These tests pin the resolution:
 *   1. A NEGATIVE (corrective) adjustment on a stranded balance is ALLOWED.
 *   2. It is bounded by the SAME balance clamp every deduction obeys, so it can
 *      only move the balance TOWARD ZERO — never below it.
 *   3. A POSITIVE grant to a LITE account is still REFUSED. Untouched.
 *
 * (1) does not weaken "LITE can never hold credits" — it is the only mechanism
 * that can ENFORCE that rule on a balance which already exists.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

// Same hoisted-Proxy shape as lib/credits/__tests__/adjust.test.ts.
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

import { postManualCreditAdjustment, readAdminCreditView } from "@/lib/credits/adjust";
import { assertCreditInvariant, deriveCreditBalance } from "@/lib/credits/ledger";
import { getOrCreateCreditAccount } from "@/lib/credits/account";
import { grantCycleCredits } from "@/lib/credits/cycle";

beforeEach(() => {
  fp.reset();
});

const BASE = {
  userId: "u1",
  reason: "Zeroing a balance stranded by the PRO to LITE downgrade on 2026-08-01",
  adminUserId: "admin_1",
};

/**
 * THE REAL-WORLD SEQUENCE, in order: a paying PRO buys credits, then downgrades.
 * The CreditAccount and its balance survive the plan change — nothing deletes
 * them — which is exactly how the money gets stranded.
 */
async function paidThenDowngradedToLite(credits: number): Promise<string> {
  fp.seedUser({ id: "u1", plan: "PRO" });
  const account = await getOrCreateCreditAccount("u1");
  await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits });
  // The downgrade. Same row, new plan.
  fp.seedUser({ id: "u1", plan: "LITE" });
  return account.id;
}

describe("an ADMIN can correct a downgraded LITE user's credit balance", () => {
  it("posts the corrective deduction and moves the stranded balance to zero", async () => {
    const accountId = await paidThenDowngradedToLite(40);

    const res = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: -40,
      clientRef: "ref-strand-fix-1",
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.entry.type).toBe("ADJUSTMENT");
    expect(res.entry.amountCredits.toNumber()).toBe(-40);
    // The AUDIT TRAIL is the whole difference between this and auto-zeroing on
    // downgrade: a named admin, a stated reason, an immutable entry.
    expect(res.entry.memo).toBe(BASE.reason);
    expect(res.entry.createdById).toBe("admin_1");
    expect(res.account.balanceCredits.toNumber()).toBe(0);

    // Still derived, not patched.
    const derived = await deriveCreditBalance(accountId);
    expect(derived.balanceCredits).toBe(0);
    await expect(assertCreditInvariant(accountId)).resolves.toBeDefined();
  });

  it("can also correct PART of the balance, leaving the rest visible", async () => {
    await paidThenDowngradedToLite(40);
    const res = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: -15,
      clientRef: "ref-strand-fix-partial",
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.account.balanceCredits.toNumber()).toBe(25);
  });
});

describe("a corrective deduction is CLAMPED at the balance", () => {
  it("can never drive a LITE balance negative", async () => {
    const accountId = await paidThenDowngradedToLite(12);

    const res = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: -20,
      clientRef: "ref-strand-overdraft",
    });

    // The SAME no-overdraft rule every other deduction obeys — reused, not a
    // second bounding rule invented for LITE.
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.refusal).toBe("INSUFFICIENT_CREDITS");
    const derived = await deriveCreditBalance(accountId);
    expect(derived.balanceCredits).toBe(12);
    await expect(assertCreditInvariant(accountId)).resolves.toBeDefined();
  });

  it("a LITE account with NOTHING stranded gets the ordinary refusal, and no account is created", async () => {
    // The carve-out is for money that already exists. With no balance there is
    // nothing to correct, so a deduction must not become a back door that
    // materialises a CreditAccount for a plan that must never have one.
    fp.seedUser({ id: "u1", plan: "LITE" });

    const res = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: -5,
      clientRef: "ref-strand-none",
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.refusal).toBe("ACCOUNT_CANNOT_HOLD_CREDITS");
    expect(fp.accounts.size).toBe(0);
  });
});

describe("a POSITIVE grant to a LITE user is still REFUSED", () => {
  it("is refused even when the account already holds stranded credits", async () => {
    // ⚠️ THE PRODUCT RULE. The carve-out above is sign-restricted precisely so
    // that this stays true: an existing balance must never become a licence to
    // add more.
    await paidThenDowngradedToLite(40);

    const res = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: 10,
      reason: "Goodwill credit",
      clientRef: "ref-strand-grant",
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.refusal).toBe("ACCOUNT_CANNOT_HOLD_CREDITS");
    expect(res.message).toContain("LITE");
    // Nothing moved.
    expect((await readAdminCreditView("u1")).balanceCredits).toBe(40);
  });
});

describe("the stranded balance stays VISIBLE to the operator", () => {
  it("the admin read side reports the balance a downgraded LITE user still holds", async () => {
    await paidThenDowngradedToLite(40);
    const view = await readAdminCreditView("u1");
    expect(view.hasAccount).toBe(true);
    expect(view.balanceCredits).toBe(40);
    expect(view.derivedBalanceCredits).toBe(40);
    expect(view.inSync).toBe(true);
  });
});
