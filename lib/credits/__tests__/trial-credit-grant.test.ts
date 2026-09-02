/**
 * THE TRIAL GRANT ITSELF — 27.5 credits, once per account, ever.
 *
 * Owner ruling, 2026-08-31: *"trial is run out of time"* / *"but still issue
 * credits"*, and on funding it: *"I'm subsidizing the trial credits"* / *"Don't
 * worry about where they came from. Just issue them"*.
 *
 * `grantTrialCredits` (lib/credits/activation.ts) is called from every path
 * that stamps a fresh `User.trialEndsAt`. Those call sites are pinned by
 * ./trial-credit-grant-is-wired.test.ts; this file pins what the function DOES.
 *
 * ⛔ THE PROPERTY THAT MATTERS MOST IS THE SECOND CALL WRITING NOTHING.
 * Credits ROLL OVER and nothing sweeps them, so a duplicate grant is permanent
 * free money — and a second trial is genuinely reachable through two operator
 * paths (the admin `trialDays` control, and the connected-account false-
 * positive restore). The idempotency key is the credit ACCOUNT id with no
 * window in it, so "this account has been funded for its trial" is a lifetime
 * fact rather than a per-window one.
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

import { grantTrialCredits } from "@/lib/credits/activation";
import { debitCredits } from "@/lib/credits/debit";
import { TRIAL_CREDIT_GRANT } from "@/lib/credits/trial-grant";

beforeEach(() => {
  fp.reset();
});

const FUTURE = new Date(Date.now() + 7 * 86_400_000);

function seedTrialer(id = "u_trial") {
  fp.seedUser({
    id,
    plan: "MAX",
    trialEndsAt: FUTURE,
    stripeSubscriptionId: null,
    trialDecisionMade: false,
  });
  return id;
}

describe("a new trial receives 27.5 credits, exactly once", () => {
  it("grants the derived amount and materialises the account", async () => {
    const id = seedTrialer();

    const res = await grantTrialCredits(id);

    expect(res.creditedNow).toBe(TRIAL_CREDIT_GRANT);
    expect(res.creditedNow).toBe(27.5);
    expect(res.duplicate).toBe(false);
    expect(res.balanceCredits).toBe(27.5);
    expect(fp.accounts.size).toBe(1);
    expect(fp.ledgerEntries.size).toBe(1);
  });

  it("⛔ a SECOND call grants nothing — the balance does not move", async () => {
    const id = seedTrialer();

    await grantTrialCredits(id);
    const again = await grantTrialCredits(id);

    expect(again.duplicate).toBe(true);
    expect(again.creditedNow).toBe(0);
    expect(again.balanceCredits).toBe(27.5);
    expect(fp.ledgerEntries.size).toBe(1);
  });

  it("⛔ a THIRD call after the credits are SPENT still grants nothing", async () => {
    // The farming shape: spend to zero, re-trigger the grant, bank another 27.5.
    // The key names the ACCOUNT, never the balance or a window, so re-running it
    // re-derives the same key and the ledger acks it as a duplicate.
    const id = seedTrialer();
    await grantTrialCredits(id);

    for (let i = 0; i < 5; i += 1) {
      await debitCredits({
        userId: id,
        plan: "MAX",
        action: "EDIT",
        refType: "EDIT_REQUEST",
        refId: `e${i}`,
        idempotencyKey: `ke${i}`,
      });
    }
    expect([...fp.accounts.values()][0].balanceCredits).toBe(7.5);

    const again = await grantTrialCredits(id);
    expect(again.duplicate).toBe(true);
    expect(again.balanceCredits).toBe(7.5);
  });

  it("⛔ writes NO CreditCycleEvent — it is not this period's allotment", async () => {
    // A cycle grant claims a billing period. A trial has not paid for one, and
    // `rollUserCycle` must still see the account as never-cycle-granted so a
    // conversion behaves like a fresh subscriber's.
    const id = seedTrialer();

    await grantTrialCredits(id);

    expect([...fp.cycleEvents.values()]).toHaveLength(0);
    expect([...fp.accounts.values()][0].currentCycleKey ?? null).toBeNull();
  });

  it("the entry is a GRANT with TRIAL provenance, so the ledger explains itself", async () => {
    const id = seedTrialer();

    await grantTrialCredits(id);

    const entry = [...fp.ledgerEntries.values()][0];
    expect(entry.type).toBe("GRANT");
    expect(entry.refType).toBe("TRIAL");
    expect(entry.refId).toBe(id);
    expect(entry.cycleKey ?? null).toBeNull();
    expect(Number(entry.amountCredits)).toBe(27.5);
  });
});

describe("the grant is the money the trial then spends", () => {
  it("funds exactly 5 edits and 15 boosted platform-posts, and no more", async () => {
    // TRIAL_CREDIT_GRANT is DERIVED as 5 x EDIT(4) + 15 x PREMIUM_POST(0.5).
    // Spending that shape must land on zero — which is what makes the number a
    // description of the owner's ruling rather than a figure someone picked.
    const id = seedTrialer();
    await grantTrialCredits(id);

    for (let i = 0; i < 5; i += 1) {
      const r = await debitCredits({
        userId: id,
        plan: "MAX",
        action: "EDIT",
        refType: "EDIT_REQUEST",
        refId: `e${i}`,
        idempotencyKey: `ke${i}`,
      });
      expect(r.ok, `edit ${i}`).toBe(true);
    }
    for (let i = 0; i < 5; i += 1) {
      const r = await debitCredits({
        userId: id,
        plan: "MAX",
        action: "PREMIUM_POST",
        unitCount: 3,
        refType: "SCHEDULED_POST_GROUP",
        refId: `g${i}`,
        idempotencyKey: `kg${i}`,
      });
      expect(r.ok, `post ${i}`).toBe(true);
    }

    expect([...fp.accounts.values()][0].balanceCredits).toBe(0);
  });
});
