/**
 * THE TRIAL GRANT ITSELF — 30 credits, once per account, ever.
 *
 * Owner ruling, 2026-09-06, verbatim: *"trial is 7 days and 5 posts worth of
 * credits"* / *"5 boosted posts across 4 platforms"* / *"they should get that
 * amount of credits"*. That corrects the 2026-08-31 *"across 3 platforms
 * each"* (which produced 27.5) to FOUR platforms, so the grant is 30.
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
import { CREDIT_RATE_VERSION, priceCredits } from "@/lib/credits/rates";
import {
  TRIAL_CREDIT_GRANT,
  TRIAL_GRANT_EDITS,
  TRIAL_GRANT_PLATFORMS_PER_VIDEO,
  TRIAL_GRANT_VIDEOS,
} from "@/lib/credits/trial-grant";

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

describe("a new trial receives 30 credits, exactly once", () => {
  it("grants the derived amount and materialises the account", async () => {
    const id = seedTrialer();

    const res = await grantTrialCredits(id);

    expect(res.creditedNow).toBe(TRIAL_CREDIT_GRANT);
    expect(res.creditedNow).toBe(30);
    expect(res.duplicate).toBe(false);
    expect(res.balanceCredits).toBe(30);
    expect(fp.accounts.size).toBe(1);
    expect(fp.ledgerEntries.size).toBe(1);
  });

  it("⛔ a SECOND call grants nothing — the balance does not move", async () => {
    const id = seedTrialer();

    await grantTrialCredits(id);
    const again = await grantTrialCredits(id);

    expect(again.duplicate).toBe(true);
    expect(again.creditedNow).toBe(0);
    expect(again.balanceCredits).toBe(30);
    expect(fp.ledgerEntries.size).toBe(1);
  });

  it("⛔ a THIRD call after the credits are SPENT still grants nothing", async () => {
    // The farming shape: spend most of it, re-trigger the grant, bank another 30.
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
    // 30 granted - 5 x EDIT(4) = 10 left. Derived, so a rate change moves it.
    const afterEdits =
      TRIAL_CREDIT_GRANT - priceCredits("EDIT", TRIAL_GRANT_EDITS, CREDIT_RATE_VERSION);
    expect(afterEdits).toBe(10);
    expect([...fp.accounts.values()][0].balanceCredits).toBe(afterEdits);

    const again = await grantTrialCredits(id);
    expect(again.duplicate).toBe(true);
    expect(again.balanceCredits).toBe(afterEdits);
  });

  it("⛔ an EXISTING trialist funded at the OLD 27.5 gets NO second, larger grant", async () => {
    // ═══ THE ONE WAY THIS CORRECTION COULD BE A MONEY LEAK ═══════════════
    // Owner, 2026-09-06: "5 boosted posts across 4 platforms" raised the grant
    // from 27.5 to 30. Every account already on a trial carries a 27.5 GRANT
    // row. If the re-grant paths (the admin `trialDays` control, the
    // connected-account restore) could see "granted 27.5, owed 30" as a
    // shortfall and top it up — or worse, re-grant in full — the correction
    // would mint credits across the whole live trial cohort.
    //
    // It cannot. The idempotency key is `credit-trial-grant:${account.id}` and
    // carries no amount, no rate version and no window, so the replay is
    // matched on the ACCOUNT alone. `assertIdempotencyPayloadMatches`
    // (lib/credits/ledger.ts) then compares `amountCredits` and REFUSES the
    // replay outright rather than acking it — 27.5 was, 30 now.
    //
    // ⚠️ IT THROWS, IT DOES NOT ACK. That is a behaviour change from the plain
    // `{ duplicate: true }` a same-amount replay returns, and it is why all
    // five call sites wrap this function in try/catch and log (register,
    // admin, google signup, trial-restore, the V1 migration). Nothing is
    // written either way: the throw happens inside `prisma.$transaction`,
    // before any insert or balance update.
    const id = seedTrialer();
    await grantTrialCredits(id);

    // Rewrite the account into the pre-2026-09-06 world: one 27.5 GRANT.
    const legacyGrant = 27.5;
    const account = [...fp.accounts.values()][0];
    account.balanceCredits = legacyGrant;
    const entry = [...fp.ledgerEntries.values()][0];
    entry.amountCredits = legacyGrant;
    expect(fp.ledgerEntries.size).toBe(1);

    await expect(grantTrialCredits(id)).rejects.toThrow();

    // NOTHING moved: no second row, no top-up to the new figure.
    expect(fp.ledgerEntries.size).toBe(1);
    expect([...fp.accounts.values()][0].balanceCredits).toBe(legacyGrant);
    expect([...fp.accounts.values()][0].balanceCredits).not.toBe(TRIAL_CREDIT_GRANT);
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
    expect(Number(entry.amountCredits)).toBe(30);
  });
});

describe("the grant is the money the trial then spends", () => {
  it("funds exactly 5 edits and 20 boosted platform-posts, and no more", async () => {
    // TRIAL_CREDIT_GRANT is DERIVED as 5 x EDIT(4) + 20 x PREMIUM_POST(0.5).
    // Owner, 2026-09-06: "5 boosted posts across 4 platforms". The loops below
    // read the constants rather than re-typing 5 and 4, so the SHAPE of the
    // spend follows the ruling instead of a literal that can go stale.
    // Spending that shape must land on zero — which is what makes the number a
    // description of the owner's ruling rather than a figure someone picked.
    const id = seedTrialer();
    await grantTrialCredits(id);

    for (let i = 0; i < TRIAL_GRANT_EDITS; i += 1) {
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
    for (let i = 0; i < TRIAL_GRANT_VIDEOS; i += 1) {
      const r = await debitCredits({
        userId: id,
        plan: "MAX",
        action: "PREMIUM_POST",
        unitCount: TRIAL_GRANT_PLATFORMS_PER_VIDEO,
        refType: "SCHEDULED_POST_GROUP",
        refId: `g${i}`,
        idempotencyKey: `kg${i}`,
      });
      expect(r.ok, `post ${i}`).toBe(true);
    }

    expect([...fp.accounts.values()][0].balanceCredits).toBe(0);

    // "and no more": the very next platform-post has nothing left to pay with.
    const overrun = await debitCredits({
      userId: id,
      plan: "MAX",
      action: "PREMIUM_POST",
      unitCount: 1,
      refType: "SCHEDULED_POST_GROUP",
      refId: "g-overrun",
      idempotencyKey: "kg-overrun",
    });
    expect(overrun.ok).toBe(false);
    expect([...fp.accounts.values()][0].balanceCredits).toBe(0);
  });
});
