/**
 * ⛔ "NET-PAID" FOR AN ACCOUNT THE CREDIT SYSTEM DOES NOT METER IS A FACT ABOUT
 *    THE **USER**, NOT ABOUT WHETHER A `CreditAccount` ROW HAPPENS TO EXIST.
 *    (recorded follow-up, 2026-08-14)
 *
 * ═══ WHAT 2026-08-13 FIXED, AND WHAT IT LEFT ═══════════════════════════════
 * `premiumPostChargeState` is the ONE predicate the reschedule seam
 * (`rescheduleNetPaid`, app/api/posts/[id]/route.ts ~3967) uses to decide
 * whether a premium post may stay on the partner rail. Summing Σ DEBIT − Σ
 * REFUND to 0 for a TRIAL-FUNDED creator said "unpaid" about a post that was
 * CORRECTLY free — `debitCreditsInTx` check (0b) writes NO ledger entry for an
 * unmetered user — and the seam downgraded it onto the free API rail. The fix
 * answers `paid: true` for a not-metered user.
 *
 * ⛳ BUT IT WAS PUT INSIDE THE `if (!account)` BRANCH, so it only applies while
 * the creator has no `CreditAccount` row. The monthly cycle driver does skip
 * trial-funded users (lib/credits/cycle-driver.ts ~305), so that holds for the
 * dominant population — but it is NOT the only thing that materialises an
 * account. `lib/stripe/credit-topup.ts` (~156) creates one for ANY user who
 * buys a credit pack, and says so: "A top-up may be the FIRST thing that
 * materialises a CreditAccount … safe even for a plan that is no longer
 * metered."
 *
 * So a trialing creator who buys a top-up acquires an account, falls out of the
 * `!account` branch, sums 0 − 0 = 0, reads `paid: false`, and every premium post
 * they reschedule is silently downgraded off the rail their trial entitles them
 * to. The account's EXISTENCE decided it, which is exactly the thing that has
 * nothing to do with the question.
 *
 * The metering check is the same predicate `debitCredits` check (0b) refuses on,
 * so asking it is what keeps the two sides of the money in agreement no matter
 * which rows exist.
 *
 * ⛳ IT IS ASKED SECOND, NOT FIRST (revised 2026-08-14). Asking it ahead of the
 * ledger bought a `user.findUnique` on EVERY call — including the hot path where
 * a real DEBIT already settles the question — and had to answer before the
 * refunds were counted, so it returned the BARE idempotency key for a
 * not-metered account that was sitting on refunds. `premiumPostChargeState` now
 * reads the ledger first and only consults the `User` when Σ DEBIT − Σ REFUND is
 * NOT positive, which is the only case where a 0 can lie about an unmetered
 * creator. Same answer for every case below, one fewer read on the paid path,
 * and the key is derived from the ledger on every path.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, p) => (holder.current as Record<string, unknown>)[p as string] },
  ),
}));

import { createFakePrisma } from "@/lib/credits/__tests__/fake-prisma";
import {
  premiumPostChargeState,
  scheduledPostChargeKey,
} from "@/lib/scheduling/hooks";
import { getOrCreateCreditAccount } from "@/lib/credits/account";
import { grantCycleCredits } from "@/lib/credits/cycle";

const fp = createFakePrisma();
holder.current = fp.client;

const POST_ID = "post-1";

/** MAX, mid-trial, no Stripe subscription — `isTrialFunded` is true, so
 *  `isCreditMeteredUser` is false and no post of theirs writes a ledger entry. */
const TRIAL_MAX = {
  id: "u-trial",
  plan: "MAX" as const,
  trialEndsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
  stripeSubscriptionId: null,
  trialDecisionMade: false,
};

/** The same plan, actually paying for it — genuinely credit-metered. */
const PAYING_MAX = {
  id: "u-paying",
  plan: "MAX" as const,
  trialEndsAt: null,
  stripeSubscriptionId: "sub_live_max",
  trialDecisionMade: true,
};

beforeEach(() => {
  fp.reset();
});

describe("premiumPostChargeState — a not-credit-metered creator owes nothing", () => {
  it("reads NET-PAID with no CreditAccount (the 2026-08-13 fix, still holding)", async () => {
    fp.seedUser(TRIAL_MAX);
    const state = await premiumPostChargeState(TRIAL_MAX.id, POST_ID);
    expect(state.paid).toBe(true);
  });

  it("⛔ reads NET-PAID once a top-up has materialised a CreditAccount, too", async () => {
    fp.seedUser(TRIAL_MAX);
    // Exactly what `lib/stripe/credit-topup.ts` does on a credit-pack purchase.
    await getOrCreateCreditAccount(TRIAL_MAX.id);

    const state = await premiumPostChargeState(TRIAL_MAX.id, POST_ID);

    expect(
      state.paid,
      "a trialing creator who bought a credit pack is downgraded off the premium " +
        "rail on every reschedule — the account's EXISTENCE decided it, not the " +
        "fact that the credit system does not meter them",
    ).toBe(true);
  });

  it("the idempotency key is byte-identical either way — nothing about the charge moves", async () => {
    fp.seedUser(TRIAL_MAX);
    const before = await premiumPostChargeState(TRIAL_MAX.id, POST_ID);
    await getOrCreateCreditAccount(TRIAL_MAX.id);
    const after = await premiumPostChargeState(TRIAL_MAX.id, POST_ID);

    expect(before.idempotencyKey).toBe(scheduledPostChargeKey(POST_ID));
    expect(after.idempotencyKey).toBe(before.idempotencyKey);
  });
});

describe("GUARDS THE GUARD — a genuinely metered creator is still answered from the LEDGER", () => {
  it("a paying MAX with an account and no debit for this post is NOT paid", async () => {
    fp.seedUser(PAYING_MAX);
    await grantCycleCredits({
      userId: PAYING_MAX.id,
      plan: "MAX",
      cycleKey: "2026-08-01",
    });

    const state = await premiumPostChargeState(PAYING_MAX.id, POST_ID);

    expect(
      state.paid,
      "answering `paid: true` for a metered creator would hand the partner a " +
        "premium post nothing billed",
    ).toBe(false);
  });

  it("a MISSING user row is still fail-CLOSED — no row is never a free tier", async () => {
    const state = await premiumPostChargeState("u-does-not-exist", POST_ID);
    expect(state.paid).toBe(false);
  });
});
