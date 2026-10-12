/**
 * ⛔ "NET-PAID" FOR AN ACCOUNT THE CREDIT SYSTEM DOES NOT METER IS A FACT ABOUT
 *    THE **USER**, NOT ABOUT WHETHER A `CreditAccount` ROW HAPPENS TO EXIST.
 *
 * ⚠️ THE FILE NAME IS HISTORICAL. It was written on 2026-08-14, when the
 * not-metered cohort this guards WAS the free trial. On 2026-08-31 the owner
 * put the trial back on credits (*"trial is run out of time"* / *"but still
 * issue credits"*), so a trialing creator is metered, is charged, and is
 * answered from the LEDGER like any paying MAX. The cohort that still needs
 * this guard is LITE / FREE / ADMIN, and the cases below are re-seeded onto it
 * rather than deleted — the PRINCIPLE is what the file exists for and it has
 * not moved an inch.
 *
 * ═══ THE PRINCIPLE ════════════════════════════════════════════════════════
 * `premiumPostChargeState` is the ONE predicate the reschedule seam
 * (`rescheduleNetPaid`, app/api/posts/[id]/route.ts) uses to decide whether a
 * premium post may stay on the partner rail. Summing Σ DEBIT − Σ REFUND to 0
 * for a creator the credit system does not meter says "unpaid" about a post
 * that was CORRECTLY free — `debitCreditsInTx` writes NO ledger entry for an
 * unmetered user — and the seam would downgrade it onto the free API rail.
 *
 * ⛳ AND THE ANSWER MUST NOT LIVE INSIDE `if (!account)`. That was the
 * 2026-08-13 gap: `lib/stripe/credit-topup.ts` materialises a `CreditAccount`
 * for ANY user in a paid session's metadata, and since 2026-08-31
 * `grantTrialCredits` materialises one for every trialing signup besides.
 * Whether a row exists has nothing to do with whether the account is metered.
 *
 * ⛳ IT IS ASKED SECOND, NOT FIRST. Asking it ahead of the ledger bought a
 * `user.findUnique` on EVERY call — including the hot path where a real DEBIT
 * already settles the question — and had to answer before the refunds were
 * counted. `premiumPostChargeState` reads the ledger first and only consults
 * the `User` when Σ DEBIT − Σ REFUND is NOT positive, which is the only case
 * where a 0 can lie about an unmetered creator.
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

/** LITE — outside the credit system by TIER, so no post of theirs ever writes a
 *  ledger entry and their Σ is 0 for reasons that have nothing to do with debt.
 *  ⚠️ THIS FIXTURE WAS A TRIALING MAX UNTIL 2026-08-31. It was swapped, not
 *  removed, because the trial stopped being the unmetered cohort that day and a
 *  guard seeded onto a cohort that no longer exists tests nothing. */
const LITE_UNMETERED = {
  id: "u-lite",
  plan: "LITE" as const,
  trialEndsAt: null,
  stripeSubscriptionId: "sub_live_lite",
  trialDecisionMade: true,
};

/** MAX, mid-trial, no Stripe subscription. Metered since 2026-08-31, so this is
 *  now a case in the GUARDS-THE-GUARD block, not an exemption. */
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

const REAL_ADMIN_ON_LITE = {
  id: "u-admin",
  plan: "LITE" as const,
  adminRole: "ADMIN",
  trialEndsAt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000),
  stripeSubscriptionId: null,
  trialDecisionMade: false,
};

beforeEach(() => {
  fp.reset();
});

describe("premiumPostChargeState — a not-credit-metered creator owes nothing", () => {
  it("reads NET-PAID with no CreditAccount", async () => {
    fp.seedUser(LITE_UNMETERED);
    const state = await premiumPostChargeState(LITE_UNMETERED.id, POST_ID);
    expect(state.paid).toBe(true);
  });

  it("⛔ reads NET-PAID once a top-up has materialised a CreditAccount, too", async () => {
    fp.seedUser(LITE_UNMETERED);
    // Exactly what `lib/stripe/credit-topup.ts` does on a credit-pack purchase.
    await getOrCreateCreditAccount(LITE_UNMETERED.id);

    const state = await premiumPostChargeState(LITE_UNMETERED.id, POST_ID);

    expect(
      state.paid,
      "an unmetered creator who bought a credit pack is downgraded off the premium " +
        "rail on every reschedule — the account's EXISTENCE decided it, not the " +
        "fact that the credit system does not meter them",
    ).toBe(true);
  });

  it("the idempotency key is byte-identical either way — nothing about the charge moves", async () => {
    fp.seedUser(LITE_UNMETERED);
    const before = await premiumPostChargeState(LITE_UNMETERED.id, POST_ID);
    await getOrCreateCreditAccount(LITE_UNMETERED.id);
    const after = await premiumPostChargeState(LITE_UNMETERED.id, POST_ID);

    expect(before.idempotencyKey).toBe(scheduledPostChargeKey(POST_ID));
    expect(after.idempotencyKey).toBe(before.idempotencyKey);
  });
});

describe("⛔ INVERTED 2026-10-12 — a real ADMIN role is never charged, so it owes nothing", () => {
  it("reads NET-PAID on MAX even when its stored tier is LITE (was: metered, paid:false)", async () => {
    // `debitCreditsInTx` check (0a) writes no DEBIT for a full admin, so an
    // empty ledger read as "unpaid" would downgrade their reschedule off the
    // partner rail. Features stay MAX; only the charge is waived.
    fp.seedUser(REAL_ADMIN_ON_LITE);
    await getOrCreateCreditAccount(REAL_ADMIN_ON_LITE.id);

    const state = await premiumPostChargeState(REAL_ADMIN_ON_LITE.id, POST_ID);

    expect(state.paid).toBe(true);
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

  it("⛔ INVERTED 2026-08-31 — a TRIALING MAX is answered from the ledger too", async () => {
    // This user used to be the whole point of the block above: metered=false,
    // so `paid: true`, so a reschedule kept the partner rail for free. The owner
    // put the trial on credits, so a trialing creator now pays for a premium
    // post like a paying MAX — and a reschedule with no DEBIT for this post is
    // genuinely unpaid. It is the least obvious consequence of that change and
    // it is asserted rather than left to be rediscovered.
    fp.seedUser(TRIAL_MAX);
    await getOrCreateCreditAccount(TRIAL_MAX.id);

    const state = await premiumPostChargeState(TRIAL_MAX.id, POST_ID);

    expect(state.paid).toBe(false);
  });

  it("a MISSING user row is still fail-CLOSED — no row is never a free tier", async () => {
    const state = await premiumPostChargeState("u-does-not-exist", POST_ID);
    expect(state.paid).toBe(false);
  });
});
