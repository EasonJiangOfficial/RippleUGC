/**
 * `postManualCreditAdjustment` (lib/credits/adjust.ts) — the operator's only
 * way to move a credit balance by hand, and the first caller of the ledger's
 * audited `ADJUSTMENT` type.
 *
 * 1 credit = $1, so the properties under test here are money properties:
 *   1. THE ENTRY IS REAL AND AUDITED — type, reason, and the acting admin.
 *   2. THE BALANCE MOVES BY EXACTLY THE AMOUNT, AND STAYS DERIVED. Proven by
 *      replaying every entry with `deriveCreditBalance` and by
 *      `assertCreditInvariant`, which throws if the cached column and the
 *      entry sum ever disagree. A patched column fails both.
 *   3. A DOUBLE-SUBMIT POSTS ONE ENTRY.
 *   4. A PLAN THAT CANNOT HOLD CREDITS IS REFUSED, WITH THAT REASON.
 *   5. AN OVER-LARGE AMOUNT NEEDS CONFIRMATION, AND A HUGE ONE IS REFUSED.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

// Same hoisted-Proxy shape as lib/credits/__tests__/refund.test.ts: vi.mock is
// hoisted above every top-level const, so the factory cannot close over `fp`.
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

import {
  CREDIT_ADJUSTMENT_CONFIRM_THRESHOLD_CREDITS,
  CREDIT_ADJUSTMENT_MAX_CREDITS,
  creditsAsDollars,
  postManualCreditAdjustment,
  readAdminCreditView,
} from "@/lib/credits/adjust";
import { assertCreditInvariant, deriveCreditBalance } from "@/lib/credits/ledger";
import { getOrCreateCreditAccount } from "@/lib/credits/account";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { InvalidCreditEntryError } from "@/lib/credits/errors";

beforeEach(() => {
  fp.reset();
});

const BASE = {
  userId: "u1",
  reason: "Goodwill credit after the double-charge on 2026-08-10",
  adminUserId: "admin_1",
};

/** A plain paid PRO account: a real subscription, no trial dates. */
async function fund(credits: number) {
  fp.seedUser({ id: "u1", plan: "PRO" });
  await getOrCreateCreditAccount("u1");
  await grantCycleCredits({
    userId: "u1",
    plan: "PRO",
    cycleKey: "2026-07",
    credits,
  });
}

describe("the entry is real, audited, and attributed", () => {
  it("posts an ADJUSTMENT carrying the reason as its memo and the admin as its author", async () => {
    await fund(20);

    const res = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: 5,
      clientRef: "ref-audited-1",
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.entry.type).toBe("ADJUSTMENT");
    expect(res.entry.amountCredits.toNumber()).toBe(5);
    // The REASON is stored verbatim. An unexplained correction to someone's
    // money is the thing this whole surface exists to prevent.
    expect(res.entry.memo).toBe(BASE.reason);
    // The AUTHOR. `postCreditEntryInTx` rejects an ADJUSTMENT without one.
    expect(res.entry.createdById).toBe("admin_1");
    expect(res.entry.refType).toBe("MANUAL_ADJUSTMENT");
  });

  it("refuses a blank reason rather than posting an unexplained correction", async () => {
    await fund(20);
    await expect(
      postManualCreditAdjustment({
        ...BASE,
        reason: "   ",
        amountCredits: 5,
        clientRef: "ref-blank-reason",
      }),
    ).rejects.toBeInstanceOf(InvalidCreditEntryError);
  });

  it("refuses a missing clientRef rather than minting one, which would break the double-click guard", async () => {
    await fund(20);
    await expect(
      postManualCreditAdjustment({
        ...BASE,
        amountCredits: 5,
        clientRef: "",
      }),
    ).rejects.toBeInstanceOf(InvalidCreditEntryError);
  });
});

describe("the balance moves by exactly the amount, and STAYS DERIVED", () => {
  it("a grant moves the balance by exactly the amount and the derived sum agrees", async () => {
    await fund(20);
    const before = await deriveCreditBalance(
      (await getOrCreateCreditAccount("u1")).id,
    );
    expect(before.balanceCredits).toBe(20);

    const res = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: 7.5,
      clientRef: "ref-derive-1",
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // The CACHED column.
    expect(res.account.balanceCredits.toNumber()).toBe(27.5);
    // The DERIVED figure, replayed from every entry. This is the assertion
    // that a direct `creditAccount.update` would fail: it would move the
    // cached column and leave the entry sum behind.
    const after = await deriveCreditBalance(res.account.id);
    expect(after.balanceCredits).toBe(27.5);
    expect(after.balanceCredits).toBe(res.account.balanceCredits.toNumber());
    // And the invariant that cross-checks all three rollups under the lock.
    await expect(assertCreditInvariant(res.account.id)).resolves.toBeDefined();
  });

  it("a deduction moves it the other way, and the invariant still holds", async () => {
    await fund(20);
    const res = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: -6,
      reason: "Reversing a mis-fired boost renewal",
      clientRef: "ref-derive-2",
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.account.balanceCredits.toNumber()).toBe(14);
    const derived = await deriveCreditBalance(res.account.id);
    expect(derived.balanceCredits).toBe(14);
    await expect(assertCreditInvariant(res.account.id)).resolves.toBeDefined();
  });

  it("NO OVERDRAFT: a deduction bigger than the balance is refused, and nothing is written", async () => {
    await fund(3);
    const accountId = (await getOrCreateCreditAccount("u1")).id;

    const res = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: -10,
      reason: "Clawback",
      clientRef: "ref-overdraft",
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.refusal).toBe("INSUFFICIENT_CREDITS");
    // The refusal did not leave a half-written entry behind.
    const derived = await deriveCreditBalance(accountId);
    expect(derived.balanceCredits).toBe(3);
    await expect(assertCreditInvariant(accountId)).resolves.toBeDefined();
  });

  it("the admin view reports the cached and derived figures as IN SYNC after an adjustment", async () => {
    await fund(20);
    await postManualCreditAdjustment({
      ...BASE,
      amountCredits: 12,
      clientRef: "ref-view-1",
    });

    const view = await readAdminCreditView("u1");
    expect(view.hasAccount).toBe(true);
    expect(view.balanceCredits).toBe(32);
    expect(view.derivedBalanceCredits).toBe(32);
    expect(view.inSync).toBe(true);
  });

  it("⚠️ PROVES THAT IS NOT VACUOUS: patching the balance column directly makes the view report DRIFT", async () => {
    // The whole point of showing derived beside cached. If some future code
    // path ever wrote the column instead of posting an entry, THIS is what the
    // operator would see — and this test is what stops the pair being decorative.
    await fund(20);
    const accountId = (await getOrCreateCreditAccount("u1")).id;
    // Reaching into the store IS the simulation: this is precisely the
    // `prisma.creditAccount.update({ balanceCredits })` that lib/credits/adjust.ts
    // contains none of.
    const row = fp.accounts.get(accountId);
    expect(row).toBeDefined();
    row!.balanceCredits = 999;

    const view = await readAdminCreditView("u1");
    expect(view.balanceCredits).toBe(999);
    expect(view.derivedBalanceCredits).toBe(20);
    expect(view.inSync).toBe(false);
  });

  it("reports no account without creating one — opening the panel must not materialise a billing row", async () => {
    const view = await readAdminCreditView("nobody");
    expect(view.hasAccount).toBe(false);
    expect(view.balanceCredits).toBe(0);
    expect(fp.accounts.size).toBe(0);
  });
});

describe("a double-submit posts exactly ONE entry", () => {
  it("the second click with the same clientRef is a replay ack, not a second grant", async () => {
    await fund(20);

    const first = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: 25,
      clientRef: "ref-double-click",
    });
    const second = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: 25,
      clientRef: "ref-double-click",
    });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;

    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);
    // SAME entry, not a second one with the same amount.
    expect(second.entry.id).toBe(first.entry.id);

    // 20 granted + 25 adjusted = 45. NOT 70.
    const derived = await deriveCreditBalance(first.account.id);
    expect(derived.balanceCredits).toBe(45);
    // Exactly two entries exist: the cycle GRANT and the one ADJUSTMENT.
    expect(derived.entryCount).toBe(2);
    await expect(assertCreditInvariant(first.account.id)).resolves.toBeDefined();
  });

  it("two DIFFERENT clientRefs are two real adjustments — the guard is not over-broad", async () => {
    await fund(20);
    await postManualCreditAdjustment({
      ...BASE,
      amountCredits: 5,
      clientRef: "ref-a",
    });
    const second = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: 5,
      clientRef: "ref-b",
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.duplicate).toBe(false);
    expect((await deriveCreditBalance(second.account.id)).balanceCredits).toBe(30);
  });

  it("the same clientRef with a DIFFERENT amount throws rather than acking a mis-collection", async () => {
    await fund(20);
    await postManualCreditAdjustment({
      ...BASE,
      amountCredits: 5,
      clientRef: "ref-mismatch",
    });
    // Not a retry. Acking this silently would post nothing while looking like
    // it posted 50.
    //
    // ⚠️ This used to THROW `IdempotencyPayloadMismatchError`, which was safe
    // but unhelpful: the admin learned only that something was wrong. It is now
    // a structured refusal naming the amount that actually landed. Pinned in
    // full by "ONE FORM SESSION COMMITS AT MOST ONE ADJUSTMENT" below.
    const res = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: 50,
      clientRef: "ref-mismatch",
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.refusal).toBe("CLIENT_REF_ALREADY_USED");
  });
});

/**
 * ⚠️ THE RULE IS "CAN THIS ACCOUNT HOLD AND SPEND CREDITS", NEVER A PLAN NAME.
 *
 * This block originally tested only LITE and FREE, because the guard was
 * `isCreditMeteredPlan(plan)` — a TIER check. An active trial resolves to an
 * effective plan of MAX, so every trialing account (and every LEGACY LITE row
 * moved onto a trial, which also resolves to MAX) sailed through it and got a
 * real ledger entry in an account `debitCredits` structurally never charged.
 * The guard is `isCreditMeteredUser`, the same predicate the debit authority
 * uses, and these tests pin BOTH directions.
 *
 * ⚠️ THE COHORT IT REFUSES SHRANK ON 2026-08-31. The owner put the trial back
 * on credits (*"but still issue credits"*), so a trialing account is metered,
 * IS charged, and can therefore hold what an operator puts in. The trial cases
 * below are INVERTED to say so. What is still refused is a tier that genuinely
 * never spends — LITE, FREE, ADMIN, ULTRA with no live trial marker — and that
 * is asserted from both sides so the inversion cannot be mistaken for the guard
 * being weakened.
 */
describe("accounts that cannot hold credits are REFUSED, with the reason", () => {
  it.each(["LITE", "FREE"] as const)(
    "%s is refused and no account is created",
    async (plan) => {
      fp.seedUser({ id: "u1", plan });

      const res = await postManualCreditAdjustment({
        ...BASE,
        amountCredits: 50,
        clientRef: `ref-${plan}`,
      });

      expect(res.ok).toBe(false);
      if (res.ok) return;
      expect(res.refusal).toBe("ACCOUNT_CANNOT_HOLD_CREDITS");
      // The message NAMES the plan and says why — "silently accepted into a
      // void" is the failure this replaces.
      expect(res.message).toContain(plan);
      expect(res.message).toContain("outside the credit system");
      // ⚠️ And critically: no CreditAccount was materialised for a plan that
      // must never have one.
      expect(fp.accounts.size).toBe(0);
    },
  );

  it("⛔ INVERTED 2026-08-31 — a TRIAL-FUNDED account CAN hold credits now", async () => {
    // Owner, 2026-08-31: *"but still issue credits"*. This test used to assert
    // `ACCOUNT_CANNOT_HOLD_CREDITS` with the message *"wait until the trial
    // converts"*, on the 2026-08-13 reasoning that a trial was never charged so
    // credits put into it would be unspendable. Both halves of that are false
    // now: a trialing creator IS metered (`isCreditMeteredUser`) and IS charged
    // for EDIT and PREMIUM_POST, so an operator adjustment lands on a balance
    // they can actually spend. Inverted, not deleted — this is the record of
    // which way the rule went.
    fp.seedUser({
      id: "u1",
      plan: "MAX",
      stripeSubscriptionId: null,
      trialEndsAt: new Date(Date.now() + 5 * 86_400_000),
      trialDecisionMade: false,
    });

    const res = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: 50,
      clientRef: "ref-trial-max",
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(fp.accounts.size).toBe(1);
    // ⛔ AND NO REFUSAL TEXT SURVIVES ANYWHERE. The old message told an operator
    // to "wait until the trial converts", which would now be advice to withhold
    // a fix from an account that can use it.
    expect(JSON.stringify(res)).not.toContain("free trial");
  });

  it("a real full admin can hold credits even when the stored creator plan is LITE", async () => {
    fp.seedUser({ id: "u1", plan: "LITE", adminRole: "ADMIN" });

    const res = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: 25,
      clientRef: "ref-full-admin-lite",
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.account.balanceCredits.toNumber()).toBe(25);
    expect((await deriveCreditBalance(res.account.id)).balanceCredits).toBe(25);
  });

  it("⛔ a LEGACY LITE row moved onto a LIVE trial can hold credits — it IS a trial", async () => {
    // The sneakiest shape in this file, and the one that changed meaning rather
    // than direction. A LITE row with a live `trialEndsAt` resolves to MAX via
    // `resolveEffectivePlan`, so it is not "a LITE account acquiring a balance"
    // — it is a creator ON the MAX trial, who is funded with 30 credits by
    // `grantTrialCredits` like every other trial and spends them like one.
    //
    // ⚠️ WHAT KEEPS LITE SAFE IS THE ABSENCE OF THE TRIAL MARKER, NOT THE PLAN
    // COLUMN. The `it.each(["LITE", "FREE"])` case above — no trial, refused,
    // no account materialised — is the guard that still holds.
    fp.seedUser({
      id: "u1",
      plan: "LITE",
      stripeSubscriptionId: null,
      trialEndsAt: new Date(Date.now() + 5 * 86_400_000),
      trialDecisionMade: false,
    });

    const res = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: 25,
      clientRef: "ref-legacy-trial",
    });

    expect(res.ok).toBe(true);
  });

  it("⛔ a LAPSED trial on a LITE row is STILL refused — the clock is what decides", async () => {
    // The other side of the case above, and the one that proves it is the TRIAL
    // doing the work and not the LITE column being ignored. Once the seven days
    // are up the row resolves to LITE/FREE again, is not metered, and cannot
    // hold credits — exactly as before this change.
    fp.seedUser({
      id: "u1",
      plan: "LITE",
      stripeSubscriptionId: null,
      trialEndsAt: new Date(Date.now() - 86_400_000),
      trialDecisionMade: false,
    });

    const res = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: 25,
      clientRef: "ref-lapsed-lite-trial",
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.refusal).toBe("ACCOUNT_CANNOT_HOLD_CREDITS");
    expect(res.message).toContain("outside the credit system");
    expect(fp.accounts.size).toBe(0);
  });

  it("an EXPIRED trial on a paid PRO account is metered again — the refusal is not sticky", async () => {
    fp.seedUser({
      id: "u1",
      plan: "PRO",
      stripeSubscriptionId: "sub_live",
      trialEndsAt: new Date(Date.now() - 86_400_000),
      trialDecisionMade: true,
    });
    const res = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: 5,
      clientRef: "ref-expired-trial",
    });
    expect(res.ok).toBe(true);
  });

  it("a CONVERTED account (real subscription, trial window still open) is metered", async () => {
    // `isTrialFunded` is false for ANY truthy subscription id, so somebody who
    // converted on day 3 is paying and must be adjustable immediately.
    fp.seedUser({
      id: "u1",
      plan: "PRO",
      stripeSubscriptionId: "sub_converted",
      trialEndsAt: new Date(Date.now() + 3 * 86_400_000),
      trialDecisionMade: true,
    });
    const res = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: 5,
      clientRef: "ref-converted",
    });
    expect(res.ok).toBe(true);
  });

  it("PRO and MAX are accepted — the refusal is not blanket", async () => {
    for (const plan of ["PRO", "MAX"] as const) {
      fp.reset();
      fp.seedUser({ id: "u1", plan });
      const res = await postManualCreditAdjustment({
        ...BASE,
        amountCredits: 1,
        clientRef: `ref-ok-${plan}`,
      });
      expect(res.ok).toBe(true);
    }
  });

  it("a user that does not exist is refused, and fails CLOSED", async () => {
    const res = await postManualCreditAdjustment({
      ...BASE,
      userId: "ghost",
      amountCredits: 5,
      clientRef: "ref-ghost",
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.refusal).toBe("USER_NOT_FOUND");
    expect(fp.accounts.size).toBe(0);
  });
});

describe("⚠️ ONE FORM SESSION COMMITS AT MOST ONE ADJUSTMENT", () => {
  it("the same ref with a CHANGED amount cannot silently no-op, and cannot double", async () => {
    await fund(20);

    const first = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: 12,
      clientRef: "form-session-1",
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    // The admin edits the number and resubmits the SAME form, believing the
    // first attempt failed. It did not.
    const second = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: 5,
      clientRef: "form-session-1",
    });

    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.refusal).toBe("CLIENT_REF_ALREADY_USED");
    // It states WHAT ACTUALLY LANDED, in both units — a bare "already used"
    // would leave the admin unable to decide what the correction should be.
    expect(second.message).toContain("+12");
    expect(second.message).toContain("$12.00");

    // And exactly ONE entry exists. Not two, and the balance is not 37.
    const derived = await deriveCreditBalance(first.account.id);
    expect(derived.balanceCredits).toBe(32);
    expect(derived.entryCount).toBe(2); // the cycle GRANT + one ADJUSTMENT
    await expect(assertCreditInvariant(first.account.id)).resolves.toBeDefined();
  });

  it("a committed-but-unacknowledged submit, retried IDENTICALLY, replays and returns the recorded amount", async () => {
    await fund(20);

    // Commits server-side; the admin never sees the response.
    const committed = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: 12,
      clientRef: "form-session-2",
    });
    expect(committed.ok).toBe(true);

    const retry = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: 12,
      clientRef: "form-session-2",
    });

    expect(retry.ok).toBe(true);
    if (!retry.ok) return;
    expect(retry.duplicate).toBe(true);
    // The ORIGINAL entry's amount, so the admin can see what really happened.
    expect(retry.entry.amountCredits.toNumber()).toBe(12);
    expect((await deriveCreditBalance(retry.account.id)).balanceCredits).toBe(32);
  });

  it("a refused submit does NOT burn the reference — confirming afterwards still posts once", async () => {
    await fund(20);
    // Nothing committed (over the confirm threshold), so the same form must
    // still be usable, including with a corrected amount.
    const refused = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: 500,
      clientRef: "form-session-3",
    });
    expect(refused.ok).toBe(false);

    const corrected = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: 50,
      clientRef: "form-session-3",
    });
    expect(corrected.ok).toBe(true);
    if (!corrected.ok) return;
    expect((await deriveCreditBalance(corrected.account.id)).balanceCredits).toBe(70);
  });

  it("the idempotency key BINDS the intent: user, signed amount, and session", async () => {
    await fund(20);
    const res = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: -6,
      reason: "Clawback",
      clientRef: "form-session-4",
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // Readable in the row itself, not merely enforced by a payload comparison
    // after the fact.
    expect(res.entry.idempotencyKey).toBe("credit-adjustment:u1:-6:form-session-4");
  });
});

describe("bounded: an extra zero cannot land silently", () => {
  it(`an amount at the ${CREDIT_ADJUSTMENT_CONFIRM_THRESHOLD_CREDITS}-credit threshold needs confirmation`, async () => {
    await fund(20);
    const res = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: CREDIT_ADJUSTMENT_CONFIRM_THRESHOLD_CREDITS,
      clientRef: "ref-confirm",
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.refusal).toBe("CONFIRMATION_REQUIRED");
    // The refusal states the DOLLARS, because an extra zero is obvious in
    // dollars and easy to miss in a bare credit count.
    expect(res.message).toContain("$100.00");
    // Nothing was posted.
    expect((await readAdminCreditView("u1")).balanceCredits).toBe(20);
  });

  it("the SAME clientRef then posts once when confirmed — confirming is a retry, not a new adjustment", async () => {
    await fund(20);
    const refused = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: 250,
      clientRef: "ref-confirm-retry",
    });
    expect(refused.ok).toBe(false);

    const confirmed = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: 250,
      clientRef: "ref-confirm-retry",
      confirmed: true,
    });
    expect(confirmed.ok).toBe(true);
    if (!confirmed.ok) return;
    expect(confirmed.duplicate).toBe(false);
    expect((await deriveCreditBalance(confirmed.account.id)).balanceCredits).toBe(270);
  });

  it("a small amount does NOT need confirmation — the gate is not in the way of routine work", async () => {
    await fund(20);
    const res = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: 4,
      clientRef: "ref-small",
    });
    expect(res.ok).toBe(true);
  });

  it(`over ${CREDIT_ADJUSTMENT_MAX_CREDITS} credits is refused outright, confirmed or not`, async () => {
    await fund(20);
    const res = await postManualCreditAdjustment({
      ...BASE,
      amountCredits: CREDIT_ADJUSTMENT_MAX_CREDITS + 0.5,
      clientRef: "ref-over-max",
      confirmed: true,
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.refusal).toBe("OVER_MAX");
    expect((await readAdminCreditView("u1")).balanceCredits).toBe(20);
  });

  it("rejects an amount that is not a half-credit multiple", async () => {
    await fund(20);
    await expect(
      postManualCreditAdjustment({
        ...BASE,
        amountCredits: 1.25,
        clientRef: "ref-fraction",
      }),
    ).rejects.toBeInstanceOf(InvalidCreditEntryError);
  });
});

describe("creditsAsDollars", () => {
  it("renders whole, fractional, and negative credits exactly", () => {
    expect(creditsAsDollars(1)).toBe("$1.00");
    expect(creditsAsDollars(0.5)).toBe("$0.50");
    expect(creditsAsDollars(10_000)).toBe("$10000.00");
    expect(creditsAsDollars(-4.5)).toBe("-$4.50");
  });
});
