/**
 * PERMANENT SENTINEL — A TRIALING CREATOR IS NEVER CHARGED AND NEVER REFUSED.
 *
 * The sibling of `lite-not-metered.test.ts`, for the cohort that is HARDER to
 * get right. LITE is safe because its TIER is not metered. The trial is not:
 * an active trial resolves to MAX, `isCreditMeteredPlan("MAX")` is true, and
 * since the owner deleted `grantTrialCredits` (2026-08-13) the account has NO
 * balance at all. So a tier-level check on this path does not merely mis-report
 * — it refuses the creator's FIRST post with INSUFFICIENT_CREDITS, which is the
 * whole trial turned into a paywall.
 *
 * Every assertion below is a NEGATIVE fact — no charge, no refusal, no account
 * row, no ledger entry — because "nothing happened" is the entire contract.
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

import { debitCredits, quoteCredits } from "@/lib/credits/debit";

beforeEach(() => {
  fp.reset();
});

const FUTURE = new Date(Date.now() + 5 * 86_400_000);
const PAST = new Date(Date.now() - 5 * 86_400_000);

const POST = {
  action: "PREMIUM_POST" as const,
  refType: "SCHEDULED_POST_GROUP",
  refId: "g1",
};

/** A freshly-registered trialing creator: MAX, no subscription, no credits. */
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

describe("the trial's FIRST post — the regression that would paywall the trial", () => {
  it("is allowed with a ZERO balance and no CreditAccount", async () => {
    const id = seedTrialer();

    const res = await debitCredits({
      userId: id,
      plan: "MAX",
      ...POST,
      idempotencyKey: "k1",
    });

    expect(res.ok).toBe(true);
    expect(res).toMatchObject({
      ok: true,
      metered: false,
      reason: "NOT_CREDIT_METERED",
      chargedCredits: 0,
    });
  });

  it("materialises NO CreditAccount, NO ledger entry, NO cycle event", async () => {
    // The zero-balance trap: an account row that looks legitimate and that some
    // future code path will debit. Absence is what makes "not metered"
    // unambiguous (lib/credits/plans.ts's header).
    const id = seedTrialer();

    await debitCredits({
      userId: id,
      plan: "MAX",
      ...POST,
      idempotencyKey: "k1",
    });

    expect([...fp.accounts.values()]).toHaveLength(0);
    expect([...fp.ledgerEntries.values()]).toHaveLength(0);
    expect([...fp.cycleEvents.values()]).toHaveLength(0);
  });

  it("survives all five trial posts without a refusal", async () => {
    // Not one lucky call — the whole allowance, on an account that never had a
    // credit to spend.
    const id = seedTrialer();

    for (let i = 0; i < 5; i += 1) {
      const res = await debitCredits({
        userId: id,
        plan: "MAX",
        ...POST,
        refId: `g${i}`,
        idempotencyKey: `k${i}`,
      });
      expect(res.ok).toBe(true);
      expect(res).toMatchObject({ metered: false });
    }
    expect([...fp.ledgerEntries.values()]).toHaveLength(0);
  });

  it("quoteCredits agrees, so the UI never greys out Schedule", async () => {
    // A read that disagreed with the debit would block the trial by
    // PRESENTATION while the server happily allowed it.
    const id = seedTrialer();

    const q = await quoteCredits(id, "MAX", "PREMIUM_POST", 1);

    expect(q).toMatchObject({
      metered: false,
      affordable: true,
      requiredCredits: 0,
      shortfallCredits: 0,
    });
  });

  it("is not metered for an EDIT either", async () => {
    // Editing is free during the trial and bounded in units of edits by
    // lib/editor/trial-subsidy.ts, never by a balance.
    const id = seedTrialer();

    const res = await debitCredits({
      userId: id,
      plan: "MAX",
      action: "EDIT",
      refType: "EDIT_REQUEST",
      refId: "e1",
      idempotencyKey: "ke1",
    });

    expect(res).toMatchObject({ ok: true, metered: false, chargedCredits: 0 });
  });
});

describe("⚠️ IT DOES NOT LEAK — the exemption is exactly one cohort", () => {
  it("STILL CHARGES a paying MAX subscriber", async () => {
    // The non-vacuity check. If this ever goes green as `metered: false`, the
    // trial branch has swallowed the entire credit system.
    fp.seedUser({
      id: "u_paid",
      plan: "MAX",
      trialEndsAt: PAST,
      stripeSubscriptionId: "sub_live",
      trialDecisionMade: true,
    });
    await fp.client.creditAccount.create({
      data: { userId: "u_paid", balanceCredits: 100, status: "ACTIVE" },
    });

    const res = await debitCredits({
      userId: "u_paid",
      plan: "MAX",
      ...POST,
      idempotencyKey: "kp",
    });

    expect(res).toMatchObject({ ok: true, metered: true });
    expect([...fp.ledgerEntries.values()].length).toBeGreaterThan(0);
  });

  it("STILL CHARGES a paying subscriber whose trialEndsAt is still in the future", async () => {
    // Converting mid-trial does not clear `trialEndsAt`. A naive
    // `trialEndsAt > now` exemption would hand this account free posting.
    fp.seedUser({
      id: "u_conv",
      plan: "MAX",
      trialEndsAt: FUTURE,
      stripeSubscriptionId: "sub_live",
      trialDecisionMade: true,
    });
    await fp.client.creditAccount.create({
      data: { userId: "u_conv", balanceCredits: 100, status: "ACTIVE" },
    });

    const res = await debitCredits({
      userId: "u_conv",
      plan: "MAX",
      ...POST,
      idempotencyKey: "kc",
    });

    expect(res).toMatchObject({ ok: true, metered: true });
  });

  it("FAILS CLOSED for a user row that does not exist", async () => {
    // A missing user is a bug or a race, never a free tier. With no row we fall
    // through to the metered path, where the absent CreditAccount refuses.
    const res = await debitCredits({
      userId: "u_ghost",
      plan: "MAX",
      ...POST,
      idempotencyKey: "kg",
    });

    expect(res.ok).toBe(false);
    expect(res).toMatchObject({ metered: true, reason: "INSUFFICIENT_CREDITS" });
  });
});
