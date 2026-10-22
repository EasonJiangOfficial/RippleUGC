/**
 * PERMANENT SENTINEL — LITE IS NOT CREDIT-METERED.
 *
 * Owner spec Q8, verbatim: "LITE isn't credit-metered at all". Credits apply to
 * PRO and MAX only; LITE keeps posting via Post-for-Me under the OLD plan-quota
 * path, which stays alive. Two metering systems coexist BY DESIGN.
 *
 * WHY THIS FILE EXISTS AS ITS OWN SUITE: a LITE user hitting an
 * insufficient-credits block is the single most likely way this design goes
 * wrong, and it would be a silent product bug — a paying customer simply cannot
 * post, with an error message about a currency their tier does not use. LITE's
 * "0 credits" (spec Q7) is NOT a zero balance; it means LITE is OUTSIDE the
 * system. Those two readings look identical in a table and behave in opposite
 * ways, so the distinction is asserted here explicitly rather than left to
 * emerge from a balance comparison.
 *
 * The assertions below deliberately check NEGATIVE facts — no account row, no
 * ledger entry, no cycle event, no block — because "nothing happened" is the
 * entire contract for a non-metered plan.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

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
  CREDIT_METERED_PLANS,
  MONTHLY_CREDIT_ALLOTMENT,
  isCreditMeteredPlan,
  monthlyCreditAllotment,
} from "@/lib/credits/plans";
import { debitCredits, quoteCredits } from "@/lib/credits/debit";
import { grantCycleCredits, expireCycleCredits } from "@/lib/credits/cycle";
import { refundCredits } from "@/lib/credits/refund";
import { priceCredits } from "@/lib/credits/rates";

beforeEach(() => {
  fp.reset();
});

/**
 * A representative billable action. ⬅️ Was `POST` until 2026-08-08; API posting
 * is no longer credit-metered on ANY plan, so `POST` is not a current billable
 * action and does not type-check as a debit input. Nothing in this suite depends
 * on which action it is — the whole point is that a non-metered plan never gets
 * as far as pricing one.
 */
// EDIT since 2026-10-21: it is the only action a new debit may charge.
const POST = {
  action: "EDIT" as const,
  refType: "EDIT_REQUEST",
  refId: "g1",
};

/**
 * Every plan the credit system must leave completely alone.
 *
 * ⬅️ `ULTRA` REMOVED 2026-08-26 — owner ruling *"ultra tier shouldn't exist
 * anywhere"*; the value is gone from the Prisma enum, so it is no longer a
 * plan the credit system could be asked about. `CREDIT_METERED_PLANS` staying
 * exactly `["MAX","PRO"]` is what still pins the rule.
 */
const NOT_METERED = ["LITE", "FREE", "ADMIN"] as const;

describe("the credit policy table (owner spec Q7/Q8)", () => {
  it("meters PRO and MAX, and NOTHING else", () => {
    expect([...CREDIT_METERED_PLANS].sort()).toEqual(["MAX", "PRO"]);
  });

  it("uses the owner's 2026-10-21 editing-only allotments: PRO 56, MAX 80", () => {
    // ⬅️ MOVED 2026-10-21. Owner: credit amounts *"Pro 56 / Max 80"*, credits
    // for editing only: 70% of $69 / $0.875 = 55.2 → 56 (14 edits); 70% of
    // $99 / $0.875 = 79.2 → 80 (20 edits). The history below is kept.
    // ═══ WHAT THIS PINNED BEFORE, AND WHY IT MOVED ═════════════════════════
    // It pinned spec Q7's "lite is 0, pro 100, max 500" (2026-07-30). Q7 was
    // written before a credit had a cash value, before the partner's costs were
    // known, and while API posting was still metered — so 100/500 were chosen
    // numbers, not derived ones.
    //
    // The owner's 2026-08-08 pricing ladder re-derived them from real costs.
    // The binding case is a customer who spends the WHOLE allotment on edits at
    // $0.875/credit (4 credits buys an edit that pays an editor $3.50):
    //
    //   PRO  $149 − $25 (1 bundled boosted campaign) −  90 × $0.875 = $45  (30% floor)
    //   MAX  $349 − $75 (3 bundled boosted campaigns) − 190 × $0.875 = $108 (31% floor)
    // The bundled campaigns are subtracted BEFORE the credits because they are
    // cost the plan carries whether or not a credit is ever spent.
    //
    // INVERTED, NOT DELETED: the reason this assertion existed — that the
    // allotments are an OWNER decision and not an agent's guess — is unchanged,
    // so it still names both numbers explicitly and still fails loudly if either
    // moves. The arithmetic that produced them is re-run against these constants
    // in lib/editor/__tests__/pay-rate.test.ts.
    expect(MONTHLY_CREDIT_ALLOTMENT).toEqual({ PRO: 56, MAX: 80 });
    // The relationship the tiers are sold on, pinned independently of the values.
    expect(MONTHLY_CREDIT_ALLOTMENT.MAX).toBeGreaterThan(MONTHLY_CREDIT_ALLOTMENT.PRO);
  });

  it.each(NOT_METERED)("%s is NOT credit-metered", (plan) => {
    expect(isCreditMeteredPlan(plan)).toBe(false);
  });

  it.each(["PRO", "MAX"] as const)("%s IS credit-metered", (plan) => {
    expect(isCreditMeteredPlan(plan)).toBe(true);
  });

  it("has NO allotment entry for LITE — asking returns null, NEVER 0", () => {
    // The trap this guards: a `0` here reads as a legitimate metered allotment,
    // and the monthly cron would create a CreditAccount with a permanent zero
    // balance that some later code path inevitably debits.
    expect(monthlyCreditAllotment("LITE")).toBeNull();
    expect(monthlyCreditAllotment("LITE")).not.toBe(0);
    expect(Object.keys(MONTHLY_CREDIT_ALLOTMENT)).not.toContain("LITE");
  });

  it.each(NOT_METERED)("%s has no allotment (null)", (plan) => {
    expect(monthlyCreditAllotment(plan)).toBeNull();
  });
});

describe("debitCredits — a LITE user is NEVER blocked and NEVER charged", () => {
  it.each(NOT_METERED)(
    "%s returns ok:true metered:false, so the standard `if (!res.ok) block()` call site proceeds",
    async (plan) => {
      const res = await debitCredits({
        userId: "u_lite",
        plan,
        ...POST,
        idempotencyKey: `k-${plan}`,
      });

      // THE load-bearing assertion. If this ever becomes ok:false, every LITE
      // user is blocked from posting by a credits error.
      expect(res.ok).toBe(true);
      if (!res.ok) throw new Error("unreachable");
      expect(res.metered).toBe(false);
      expect(res.chargedCredits).toBe(0);
    },
  );

  it("NEVER reports INSUFFICIENT_CREDITS for a LITE user, even with the balance at zero", async () => {
    const res = await debitCredits({
      userId: "u_lite",
      plan: "LITE",
      action: "EDIT", // the expensive action (4 credits)
      refType: "EDIT_JOB",
      refId: "j1",
      idempotencyKey: "lite-edit",
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    if (res.metered) throw new Error("LITE must never be metered");
    expect(res.reason).toBe("NOT_CREDIT_METERED");
  });

  it("touches NO credit table for a LITE user — no account, no ledger entry", async () => {
    await debitCredits({ userId: "u_lite", plan: "LITE", ...POST, idempotencyKey: "k1" });
    expect(fp.accounts.size).toBe(0);
    expect(fp.ledgerEntries.size).toBe(0);
    expect(fp.cycleEvents.size).toBe(0);
  });

  it("does not even consult the KILL SWITCH for a LITE user (the branch returns first)", async () => {
    // An engaged switch halts credit spending. A LITE user does not spend
    // credits, so a billing incident must not take LITE's posting offline.
    fp.setKillSwitch({ engaged: true, reason: "billing incident" });
    const res = await debitCredits({ userId: "u_lite", plan: "LITE", ...POST, idempotencyKey: "k" });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.metered).toBe(false);
  });

  it("is not fooled by a LITE user who somehow HAS an account with a zero balance", async () => {
    // Belt and braces: even if a stale/legacy account row exists (e.g. a
    // downgraded ex-PRO user), the PLAN decides, not the balance.
    await fp.client.creditAccount.create({ data: { userId: "u_lite", balanceCredits: 0 } });
    const res = await debitCredits({ userId: "u_lite", plan: "LITE", ...POST, idempotencyKey: "k" });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.metered).toBe(false);
    expect(fp.ledgerEntries.size).toBe(0);
  });

  it("still meters a PRO user (proves the branch is a real discriminator, not a blanket bypass)", async () => {
    await grantCycleCredits({ userId: "u_pro", plan: "PRO", cycleKey: "2026-07" });
    const res = await debitCredits({ userId: "u_pro", plan: "PRO", ...POST, idempotencyKey: "p" });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.metered).toBe(true);
    expect(res.chargedCredits).toBe(priceCredits("EDIT"));
  });
});

describe("grantCycleCredits — a LITE user gets NO account and NO zero-grant", () => {
  it.each(NOT_METERED)("%s is skipped entirely", async (plan) => {
    const res = await grantCycleCredits({ userId: "u_x", plan, cycleKey: "2026-07" });
    expect(res.skipped).toBe(true);
    if (!res.skipped) throw new Error("unreachable");
    expect(res.reason).toBe("NOT_CREDIT_METERED");
    expect(res.grantedCredits).toBe(0);
    expect(res.creditAccountId).toBeNull();
  });

  it("creates NO CreditAccount row for a LITE user (an account with a permanent 0 balance is a trap)", async () => {
    await grantCycleCredits({ userId: "u_lite", plan: "LITE", cycleKey: "2026-07" });
    expect(fp.accounts.size).toBe(0);
    expect(fp.ledgerEntries.size).toBe(0);
    expect(fp.cycleEvents.size).toBe(0);
  });

  it("an operator `credits` override does NOT smuggle a grant onto a non-metered plan", async () => {
    const res = await grantCycleCredits({
      userId: "u_lite",
      plan: "LITE",
      cycleKey: "2026-07",
      credits: 50,
    });
    expect(res.skipped).toBe(true);
    expect(fp.accounts.size).toBe(0);
  });

  it("derives the allotment from the plan without being told: PRO", async () => {
    // The VALUES are pinned once, with the owner's quote, in the policy-table
    // describe at the top of this file. What this asserts is that the GRANT
    // reads them from the table instead of being handed a number.
    const res = await grantCycleCredits({ userId: "u_pro", plan: "PRO", cycleKey: "2026-07" });
    expect(res.skipped).toBe(false);
    if (res.skipped) throw new Error("unreachable");
    expect(res.grantedCredits).toBe(MONTHLY_CREDIT_ALLOTMENT.PRO);
    expect(res.balanceCredits).toBe(MONTHLY_CREDIT_ALLOTMENT.PRO);
  });

  it("derives the allotment from the plan without being told: MAX", async () => {
    const res = await grantCycleCredits({ userId: "u_max", plan: "MAX", cycleKey: "2026-07" });
    expect(res.skipped).toBe(false);
    if (res.skipped) throw new Error("unreachable");
    expect(res.grantedCredits).toBe(MONTHLY_CREDIT_ALLOTMENT.MAX);
  });
});

describe("quoteCredits — the UI must never disable a LITE user's Schedule button", () => {
  it.each(NOT_METERED)("%s always quotes as affordable", async (plan) => {
    const q = await quoteCredits("u_x", plan, "EDIT", 1);
    expect(q.metered).toBe(false);
    expect(q.affordable).toBe(true);
    expect(q.shortfallCredits).toBe(0);
  });

  it("a PRO user with an empty balance is correctly NOT affordable", async () => {
    const q = await quoteCredits("u_pro", "PRO", "EDIT", 1);
    expect(q.metered).toBe(true);
    expect(q.affordable).toBe(false);
    expect(q.requiredCredits).toBe(4);
    expect(q.shortfallCredits).toBe(4);
  });
});

describe("refundCredits / the operator expireCycleCredits — plan-agnostic, and safe for LITE", () => {
  it("refunding a LITE user is a typed no-op, not a crash and not a credit", async () => {
    const res = await refundCredits({
      userId: "u_lite",
      refType: "SCHEDULED_POST_GROUP",
      refId: "g1",
      idempotencyKey: "r",
    });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.reason).toBe("NOTHING_TO_REFUND");
    expect(fp.accounts.size).toBe(0);
  });

  it("an operator expiry against a LITE user is a no-op and creates nothing", async () => {
    const res = await expireCycleCredits({ userId: "u_lite", cycleKey: "2026-07" });
    expect(res.expiredCredits).toBe(0);
    expect(fp.accounts.size).toBe(0);
    expect(fp.cycleEvents.size).toBe(0);
  });

  it("SUPPORT CAN STILL ZERO AN EX-PRO USER'S BALANCE AFTER THEY MOVE TO LITE", async () => {
    // ⚠️ THIS IS NOT THE CYCLE BEHAVIOUR. As of 2026-07-31 credits roll over
    // (reversing spec Q2) and a downgraded user KEEPS their balance — see
    // __tests__/cycle-driver.test.ts. What is pinned here is that the operator
    // capability stays plan-agnostic: if it were gated on "is currently
    // metered", support could not act on a downgraded account at all (fraud,
    // chargeback, closure), which is the one case they most need it for.
    await grantCycleCredits({ userId: "u_down", plan: "PRO", cycleKey: "2026-07" });
    const res = await expireCycleCredits({ userId: "u_down", cycleKey: "2026-07" });
    expect(res.expiredCredits).toBe(MONTHLY_CREDIT_ALLOTMENT.PRO);
    expect(res.balanceCredits).toBe(0);
  });
});
