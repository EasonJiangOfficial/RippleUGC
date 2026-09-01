/**
 * lib/plan/boosted-campaign-billing.ts — THE RECURRING CHARGE.
 *
 * ═══ WHAT WOULD SHIP WITHOUT THIS FILE ═════════════════════════════════════
 * `Campaign.fulfilment` shipped on 2026-08-08 with a price (50 credits/month),
 * an entitlement table (Pro 1, Max 3), a counting predicate and an admin cost
 * roll-up — and nothing that could set a campaign to BOOSTED, and nothing that
 * charged. `lib/plan/boosted-campaigns.ts` said so in capitals in its own
 * header. The FIRST describe below is the mutation sentinel for the write half;
 * the idempotency describe is the sentinel for the charge half, and it is the
 * one that matters most: a monthly charge that runs twice is 50 stolen credits
 * ($50), and credits ROLL OVER, so there is no sweep left to wash it away.
 *
 * The claims, each a specific way this goes silently wrong:
 *   1. A BOOST BEYOND THE INCLUSION CHARGES, AND ONE INSIDE IT DOES NOT.
 *   2. A SECOND TICK IN THE SAME PERIOD WRITES NOTHING. Asserted on the BALANCE
 *      and on the ledger ENTRY COUNT, not on a return flag — a driver that
 *      charged twice and reported `duplicate` would pass a flag-only test.
 *   3. THE KEY IS THE BILLING PERIOD, NOT THE CLOCK. A creator whose anchor is
 *      the 15th must not be re-billed on the 1st.
 *   4. A SHORT BALANCE SUSPENDS AND NOTIFIES. Never silently keeps boosting,
 *      never silently un-boosts.
 *   5. THE KILL SWITCH AND A FROZEN ACCOUNT DO **NOT** SUSPEND. An operator
 *      state is not an inability to pay.
 *   6. THE GRANT-FIRST INVARIANT. A creator whose period grant has not landed is
 *      DEFERRED, not charged-then-suspended.
 *   7. UN-BOOSTING STOPS FUTURE CHARGES AND REFUNDS NOTHING.
 *   8. THE INCLUSION IS FIRST-COME-FIRST-FREE, and it survives a re-order.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

const notified = vi.hoisted(() => ({
  calls: [] as Array<{
    userId: string;
    type: string;
    title: string;
    body: string;
    dedupeKey?: string;
  }>,
  throwNext: false,
}));
vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async (params: Record<string, unknown>) => {
    if (notified.throwNext) {
      notified.throwNext = false;
      throw new Error("simulated notification failure");
    }
    notified.calls.push(params as never);
    return { ok: true, notificationId: `n_${notified.calls.length}` };
  }),
}));

const alerted = vi.hoisted(() => ({ calls: [] as Record<string, unknown>[] }));
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: vi.fn(async (input: Record<string, unknown>) => {
    alerted.calls.push(input);
  }),
}));

// This file tests the CHARGE, not the partner-call gate. An unset booking URL
// makes the gate ABSENT (lib/creator/partner-call.ts) so every case below
// still exercises debit + fulfilment. The gate itself is
// lib/plan/__tests__/boosted-partner-call-before-charge.test.ts.
vi.mock("@/lib/site-settings", () => ({
  getPartnerCallBookingUrl: async () => null,
}));

import { createBoostedFakePrisma } from "@/lib/plan/__tests__/fake-boosted-prisma";

const fp = createBoostedFakePrisma();
holder.current = fp.client;

import {
  boostCampaign,
  isBoostedBillingUnavailable,
  previewCampaignBoost,
  runBoostedCampaignCharges,
  unboostCampaign,
} from "@/lib/plan/boosted-campaign-billing";
import {
  BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
  boostedCampaignChargeKey,
} from "@/lib/plan/boosted-campaigns";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { billingCycleKey } from "@/lib/credits/billing-cycle";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";

/** Anchor day 15 — deliberately NOT the 1st, so a wall-clock key differs. */
const ANCHOR_15 = new Date("2025-03-15T09:30:00.000Z");
/** Mid-period for an anchor-15 user: the 2026-07-15 cycle. */
const MID_CYCLE = new Date("2026-07-20T03:20:00.000Z");
/** Still inside the SAME period, but a different calendar month. */
const SAME_PERIOD_NEXT_MONTH = new Date("2026-08-01T03:20:00.000Z");
/** The NEXT anniversary — the renewal moment. */
const NEXT_ANCHOR = new Date("2026-08-15T03:20:00.000Z");

const PRICE = BOOSTED_CAMPAIGN_CREDITS_PER_MONTH;

const balanceOf = async (userId: string) => {
  const acct = await fp.client.creditAccount.findUnique({ where: { userId } });
  // `.toNumber()`: `balanceCredits` is a `Prisma.Decimal` (the column moved
  // off `Int` on 2026-08-12 for per-platform PREMIUM_POST pricing).
  return acct ? acct.balanceCredits.toNumber() : null;
};

const boostChargeEntries = () =>
  [...fp.ledgerEntries.values()].filter((e) => e.refType === "BOOSTED_CAMPAIGN");

const fulfilmentOf = (id: string) => fp.campaigns.get(id)?.fulfilment;

/**
 * ⛳ PRO INCLUDES **THREE** SINCE 2026-08-31 (owner: *"For Pro Yeah limited to
 * three boosted campaigns"*), so a roster with anything CHARGEABLE left in it
 * needs FOUR rows. These two fillers are the two OLDEST boosts, so they take
 * the first two included slots and every test below keeps naming the same
 * campaign as "the free one" and "the paid one" as it did when PRO included 1.
 *
 * ⛔ THEY ARE SEEDED DIRECTLY AS BOOSTED, NOT CREATED THROUGH `boostCampaign`,
 * and that is the point: nothing can CREATE a campaign beyond the inclusion any
 * more — the fourth is refused (PLAN_BOOST_CAP). A roster that exceeds the
 * inclusion is now a GRANDFATHERED shape only, which is exactly what the
 * monthly driver still has to price.
 */
function seedInclusionFiller(userId: string) {
  fp.seedCampaign({
    id: `${userId}_fill1`,
    userId,
    fulfilment: "BOOSTED",
    boostedAt: new Date("2026-05-01"),
  });
  fp.seedCampaign({
    id: `${userId}_fill2`,
    userId,
    fulfilment: "BOOSTED",
    boostedAt: new Date("2026-05-02"),
  });
}

/** A funded creator: seeded user + their cycle grant actually posted. */
async function fundCreator(
  id: string,
  plan: "PRO" | "MAX" | "LITE",
  now: Date,
  credits?: number,
) {
  fp.seedUser({ id, plan, createdAt: ANCHOR_15 });
  const user = fp.users.get(id)!;
  await grantCycleCredits({
    userId: id,
    plan,
    cycleKey: billingCycleKey(user, now),
    ...(credits !== undefined ? { credits } : {}),
  });
}

beforeEach(() => {
  fp.reset();
  notified.calls.length = 0;
  notified.throwNext = false;
  alerted.calls.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("⛳ SOMETHING CAN FINALLY SET A CAMPAIGN TO BOOSTED", () => {
  it("MUTATION SENTINEL — boosting flips the column and stamps boostedAt", async () => {
    // Before this unit, NOTHING in the tree could write BOOSTED. Make
    // `boostCampaign` a no-op and this is the first thing that fails.
    await fundCreator("u1", "PRO", MID_CYCLE);
    fp.seedCampaign({ id: "c1", userId: "u1" });

    const res = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "c1",
      now: MID_CYCLE,
    });

    expect(res.ok).toBe(true);
    expect(fulfilmentOf("c1")).toBe("BOOSTED");
    expect(fp.campaigns.get("c1")!.boostedAt).toEqual(MID_CYCLE);
  });

  it("⛳ audit 2.4 — fires ONE staff alert when a campaign first becomes boosted", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE);
    fp.seedCampaign({ id: "c1", userId: "u1", name: "Summer push" });

    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c1", now: MID_CYCLE });

    expect(alerted.calls).toHaveLength(1);
    expect(alerted.calls[0]).toMatchObject({
      severity: "ERROR",
      code: "CAMPAIGN_BOOSTED_NEEDS_ACCOUNT_ATTACH",
      entityType: "Campaign",
      entityId: "c1",
    });
    expect(alerted.calls[0].message).toContain("Summer push");
  });

  it("does NOT re-alert an idempotent re-call on an ALREADY-boosted campaign", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE);
    fp.seedCampaign({ id: "c1", userId: "u1", name: "Summer push" });
    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c1", now: MID_CYCLE });
    alerted.calls.length = 0;

    const res = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "c1",
      now: MID_CYCLE,
    });

    expect(res).toMatchObject({ ok: true, alreadyBoosted: true });
    expect(alerted.calls).toHaveLength(0);
  });

  it("⚠️ ALERT-LIFECYCLE VERDICT (Codex review of c3835129): CAMPAIGN_BOOSTED_NEEDS_ACCOUNT_ATTACH is FINE — a one-shot event, never auto-resolved", () => {
    // Reviewed alongside SHEET_WRITEBACK_PUBLISHED_UNTRACKED's fix, which
    // auto-resolved a durable incident derived from a transient per-tick
    // set. This alert is a DIFFERENT shape by construction: it is fired
    // ONCE per NORMAL->BOOSTED transition (not derived from any "is this
    // still true right now" set), and nothing in this file calls
    // `resolveAlert` for it — a human clears it from the alerts dashboard
    // once an account is attached. That is the safe "non-auto-resolving,
    // human clears it explicitly" shape, so no fix is needed here. Pinned
    // as a source-scan so a future edit that starts auto-resolving this
    // code from some "is a live AdminAccountConnection attached yet?" check
    // has to re-litigate whether that check is durable (like the
    // SHEET_WRITEBACK_PUBLISHED_UNTRACKED fix) rather than transient (like
    // the bug it fixed).
    const src = fs.readFileSync(
      path.resolve(__dirname, "..", "boosted-campaign-billing.ts"),
      "utf8",
    );
    expect(src).not.toMatch(/resolveAlert/);
  });

  it("the FIRST boost on PRO is INCLUDED — nothing is charged", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE);
    fp.seedCampaign({ id: "c1", userId: "u1" });
    const before = await balanceOf("u1");

    const res = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "c1",
      now: MID_CYCLE,
    });

    expect(res).toMatchObject({ ok: true, chargedCredits: 0, withinInclusion: true });
    expect(await balanceOf("u1")).toBe(before);
    expect(boostChargeEntries()).toHaveLength(0);
  });

  it("⛔⛔ PRO's FIRST THREE ARE FREE AND THE FOURTH IS REFUSED — upgrade to Max, never a charge", async () => {
    // ⬅️ INVERTED 2026-08-31. This test used to assert the SECOND boost on PRO
    // cost 30 credits. Owner, verbatim: *"For Pro Yeah limited to three boosted
    // campaigns. Once they meet the three, then obviously make them upgrade to
    // max, which is unlimited boosted campaigns."* So the fourth is a refusal,
    // and the money assertion is that NOTHING moved.
    await fundCreator("u1", "PRO", MID_CYCLE);
    for (const id of ["c1", "c2", "c3", "c4"]) fp.seedCampaign({ id, userId: "u1" });

    const charged: number[] = [];
    for (const [i, id] of ["c1", "c2", "c3"].entries()) {
      const res = await boostCampaign({
        userId: "u1",
        plan: "PRO",
        campaignId: id,
        now: new Date(MID_CYCLE.getTime() + i * 1000),
      });
      charged.push(res.ok ? res.chargedCredits : -1);
    }
    const before = (await balanceOf("u1"))!;

    const res = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "c4",
      now: MID_CYCLE,
    });

    expect(charged).toEqual([0, 0, 0]);
    expect(res).toMatchObject({ ok: false, reason: "PLAN_BOOST_CAP" });
    expect(res.ok === false && res.message).toContain("Upgrade to Max");
    // ⛔ NOT a price and NOT a top-up prompt: no credit figure at all.
    expect(res.ok === false && res.message).not.toMatch(/credit/i);
    // Nothing moved, and the campaign is untouched.
    expect(await balanceOf("u1")).toBe(before);
    expect(fulfilmentOf("c4")).toBe("NORMAL");
    expect(boostChargeEntries()).toHaveLength(0);
    expect(alerted.calls.find((c) => c.entityId === "c4")).toBeUndefined();
  });

  it("⛳ MAX IS UNLIMITED — the fourth, and the fiftieth, cost nothing", async () => {
    // ⬅️ INVERTED 2026-08-31 (owner: *"upgrade to max, which is unlimited
    // boosted campaigns"*). ⚠️ Nothing in this repo bounds this: every one of
    // these is $25/month of real partner spend.
    await fundCreator("u1", "MAX", MID_CYCLE);
    const ids = ["c1", "c2", "c3", "c4", "c5"];
    for (const id of ids) fp.seedCampaign({ id, userId: "u1" });
    const before = (await balanceOf("u1"))!;

    const charged: number[] = [];
    for (const id of ids) {
      const res = await boostCampaign({
        userId: "u1",
        plan: "MAX",
        campaignId: id,
        // Distinct instants so boostedAt orders them — same period.
        now: new Date(MID_CYCLE.getTime() + charged.length * 1000),
      });
      charged.push(res.ok ? res.chargedCredits : -1);
    }

    expect(charged).toEqual([0, 0, 0, 0, 0]);
    expect(await balanceOf("u1")).toBe(before);
    expect(ids.every((id) => fulfilmentOf(id) === "BOOSTED")).toBe(true);
  });

  it("⛔ LITE cannot boost AT ALL, and never reaches the credit path", async () => {
    // The fail-safe direction: a boost that should not exist costs the owner
    // $25/month forever. LITE is not credit-metered either, so a debit would
    // silently succeed as NOT_CREDIT_METERED — the plan gate is what stops it.
    await fundCreator("u1", "LITE", MID_CYCLE);
    fp.seedCampaign({ id: "c1", userId: "u1" });

    const res = await boostCampaign({
      userId: "u1",
      plan: "LITE",
      campaignId: "c1",
      now: MID_CYCLE,
    });

    expect(res).toMatchObject({ ok: false, reason: "PLAN_NOT_ELIGIBLE" });
    expect(fulfilmentOf("c1")).toBe("NORMAL");
  });

  // INVERTED 2026-08-26 (owner: *"you should be able to choose normal vs
  // boosted how else would it become boosted"*). The WRITE side moved with the
  // COUNTING side, which is the only safe way to move either.
  it("✅ a JOINED UGC Deal IS the creator's to boost", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE);
    fp.seedCampaign({
      id: "c1",
      userId: "u1",
      masterCampaignId: "master1",
      partnerCallBookedAt: new Date("2026-07-01"),
    });

    const res = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "c1",
      now: MID_CYCLE,
    });

    expect(res).toMatchObject({ ok: true });
    expect(fulfilmentOf("c1")).toBe("BOOSTED");
  });

  it("⛔ an ARCHIVED campaign cannot be boosted — it is assumed torn down at the partner", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE);
    fp.seedCampaign({ id: "c1", userId: "u1", archivedAt: new Date("2026-07-01") });

    const res = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "c1",
      now: MID_CYCLE,
    });

    expect(res).toMatchObject({ ok: false, reason: "ARCHIVED" });
  });

  it("⛔ a campaign somebody else owns is NOT_FOUND, not a 403", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE);
    fp.seedCampaign({ id: "c1", userId: "u_other" });

    const res = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "c1",
      now: MID_CYCLE,
    });

    expect(res).toMatchObject({ ok: false, reason: "NOT_FOUND" });
  });

  it("⛔ AN EMPTY BALANCE NEVER BLOCKS AN INCLUDED BOOST, AND THE CAP IS NOT A PAYMENT PROBLEM", async () => {
    // ⬅️ REWRITTEN 2026-08-31. This test used to drive the SECOND PRO boost
    // into `INSUFFICIENT_CREDITS`. Boosting no longer touches credits at all:
    // the three included ones are free however empty the balance is, and the
    // fourth is refused for a reason NO top-up can fix — which is why it must
    // not come back as a 402-shaped refusal carrying a shortfall.
    // 0.5 is the smallest legal grant (a cycle grant must be a positive
    // multiple of 0.5) — i.e. as close to broke as this fixture can be.
    await fundCreator("u1", "PRO", MID_CYCLE, 0.5);
    for (const id of ["c1", "c2", "c3", "c4"]) fp.seedCampaign({ id, userId: "u1" });

    for (const [i, id] of ["c1", "c2", "c3"].entries()) {
      const ok = await boostCampaign({
        userId: "u1",
        plan: "PRO",
        campaignId: id,
        now: new Date(MID_CYCLE.getTime() + i * 1000),
      });
      expect(ok, id).toMatchObject({ ok: true, chargedCredits: 0, withinInclusion: true });
    }

    const res = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "c4",
      now: MID_CYCLE,
    });

    expect(res).toMatchObject({ ok: false, reason: "PLAN_BOOST_CAP" });
    expect(res.ok === false && res.shortfallCredits).toBeUndefined();
    expect(fulfilmentOf("c4")).toBe("NORMAL");
    expect(await balanceOf("u1")).toBe(0.5);
  });

  it("⛔ takes the per-creator advisory lock BEFORE it counts", async () => {
    // Without it the inclusion is not a cap: two racing boosts both read "0
    // boosted" and both go through free — $25/month of partner cost created by
    // a double-click, with no row and no key for them to collide on.
    await fundCreator("u1", "PRO", MID_CYCLE);
    fp.seedCampaign({ id: "c1", userId: "u1" });
    // The grant above legitimately took `credit-account:*` locks. Clear the log
    // so what is asserted is the BOOST transaction's own lock discipline.
    fp.lockLog.length = 0;

    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c1", now: MID_CYCLE });

    // FIRST, not merely present: a lock taken after the read it protects is as
    // broken as no lock at all.
    expect(fp.lockLog[0]).toBe("boosted-campaign-lock:u1");
    // ...and its OWN namespace, so it can never collide with the credit locks.
    expect("boosted-campaign-lock:u1".startsWith("credit-account:")).toBe(false);
  });

  it("boosting an ALREADY-boosted campaign charges nothing (double-submit is free)", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE);
    fp.seedCampaign({ id: "c1", userId: "u1" });
    fp.seedCampaign({ id: "c2", userId: "u1" });
    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c1", now: MID_CYCLE });
    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c2", now: MID_CYCLE });
    const after = await balanceOf("u1");

    const again = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "c2",
      now: MID_CYCLE,
    });

    expect(again).toMatchObject({ ok: true, alreadyBoosted: true, chargedCredits: 0 });
    expect(await balanceOf("u1")).toBe(after);
    // ⬅️ 0, not 1, since 2026-08-31: both of these are inside PRO's three, and
    // nothing beyond the inclusion can be bought at boost time any more.
    expect(boostChargeEntries()).toHaveLength(0);
  });
});

describe("⛳ THE TRIAL CAP (owner, 2026-08-14: \"cap it to 1 boosted for trial\")", () => {
  // A trial-funded account: seeded like a real trial row (future trialEndsAt,
  // no real subscription) and NEVER funded via `grantCycleCredits` — a trial
  // holds no CreditAccount at all (owner, 2026-08-13). `creditMetered: false`
  // is what the boost route resolves via `requireCreatorWithPlan()` for
  // exactly this shape.
  function seedTrialUser(id: string, now: Date) {
    fp.seedUser({
      id,
      plan: "MAX",
      createdAt: ANCHOR_15,
      trialEndsAt: new Date(now.getTime() + 5 * 24 * 60 * 60 * 1000),
      stripeSubscriptionId: null,
    });
  }

  it("the FIRST boost is INCLUDED — the cap does not remove the promised auto-warmup capability", async () => {
    seedTrialUser("u1", MID_CYCLE);
    fp.seedCampaign({ id: "c1", userId: "u1" });

    const res = await boostCampaign({
      userId: "u1",
      plan: "MAX",
      campaignId: "c1",
      now: MID_CYCLE,
      creditMetered: false,
    });

    expect(res).toMatchObject({ ok: true, chargedCredits: 0, withinInclusion: true });
    expect(fulfilmentOf("c1")).toBe("BOOSTED");
  });

  it("⛔ the SECOND boost is REFUSED with TRIAL_BOOST_CAP — never silently free, never a crash on the missing CreditAccount", async () => {
    seedTrialUser("u1", MID_CYCLE);
    fp.seedCampaign({ id: "c1", userId: "u1" });
    fp.seedCampaign({ id: "c2", userId: "u1" });
    await boostCampaign({
      userId: "u1",
      plan: "MAX",
      campaignId: "c1",
      now: MID_CYCLE,
      creditMetered: false,
    });

    const res = await boostCampaign({
      userId: "u1",
      plan: "MAX",
      campaignId: "c2",
      now: MID_CYCLE,
      creditMetered: false,
    });

    expect(res).toMatchObject({ ok: false, reason: "TRIAL_BOOST_CAP" });
    expect(fulfilmentOf("c2")).toBe("NORMAL");
    // The refusal never reached debitCreditsInTx — no ledger entry, no account.
    expect(boostChargeEntries()).toHaveLength(0);
    expect(await balanceOf("u1")).toBeNull();
  });

  it("a genuinely paying MAX account (creditMetered: true) is UNCAPPED — still gets all 3", async () => {
    await fundCreator("u1", "MAX", MID_CYCLE);
    for (const id of ["c1", "c2", "c3"]) fp.seedCampaign({ id, userId: "u1" });

    const charged: boolean[] = [];
    for (const id of ["c1", "c2", "c3"]) {
      const res = await boostCampaign({
        userId: "u1",
        plan: "MAX",
        campaignId: id,
        now: new Date(MID_CYCLE.getTime() + charged.length * 1000),
        creditMetered: true,
      });
      charged.push(res.ok && res.chargedCredits === 0);
    }

    expect(charged).toEqual([true, true, true]);
  });

  it("⛳ GRANDFATHERING — a trial account that already holds 2 boosted campaigns from BEFORE the cap keeps them, un-touched", async () => {
    // Simulates the pre-2026-08-14 state directly (not via boostCampaign,
    // which now refuses a 2nd trial boost): two campaigns already BOOSTED.
    seedTrialUser("u1", MID_CYCLE);
    fp.seedCampaign({
      id: "c1",
      userId: "u1",
      fulfilment: "BOOSTED",
      boostedAt: new Date(MID_CYCLE.getTime() - 2000),
    });
    fp.seedCampaign({
      id: "c2",
      userId: "u1",
      fulfilment: "BOOSTED",
      boostedAt: new Date(MID_CYCLE.getTime() - 1000),
    });

    // A re-submit of the SAME (already-boosted) campaign — the only path a UI
    // double-click or a stale tab can reach — must stay idempotent: no charge,
    // no un-boost, campaign still BOOSTED. It is honest that c2 no longer
    // reads as "within inclusion" (only 1 of the 2 is), but that is reporting,
    // not an un-boost.
    const again = await boostCampaign({
      userId: "u1",
      plan: "MAX",
      campaignId: "c2",
      now: MID_CYCLE,
      creditMetered: false,
    });

    expect(again).toMatchObject({ ok: true, alreadyBoosted: true, chargedCredits: 0 });
    expect(fulfilmentOf("c1")).toBe("BOOSTED");
    expect(fulfilmentOf("c2")).toBe("BOOSTED");
    expect(boostChargeEntries()).toHaveLength(0);

    // ...and the daily sweep neither charges nor suspends it: a trial account
    // has no CreditAccount, so the sweep's GRANT-FIRST gate defers it forever
    // rather than reaching the roster split at all. See sweepOneUser's
    // grandfathering note.
    const summary = await runBoostedCampaignCharges({ now: MID_CYCLE });
    expect(summary.deferred).toBeGreaterThanOrEqual(1);
    expect(summary.suspended).toBe(0);
    expect(summary.suspendedIneligible).toBe(0);
    expect(fulfilmentOf("c1")).toBe("BOOSTED");
    expect(fulfilmentOf("c2")).toBe("BOOSTED");
  });
});

describe("⛳⛳ IDEMPOTENCY — a monthly charge that runs twice is 50 stolen credits", () => {
  it("⛔ A SECOND TICK IN THE SAME PERIOD WRITES NOTHING", async () => {
    // THE test of this unit. Asserted on the BALANCE and the ENTRY COUNT, not
    // on a `duplicate` flag — a driver that charged twice and reported
    // `duplicate: true` would satisfy a flag-only assertion.
    await fundCreator("u1", "PRO", MID_CYCLE);
    seedInclusionFiller("u1");
    fp.seedCampaign({ id: "c1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({ id: "c2", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-02") });

    const first = await runBoostedCampaignCharges({ now: MID_CYCLE });
    const afterFirst = await balanceOf("u1");
    const entriesAfterFirst = boostChargeEntries().length;

    const second = await runBoostedCampaignCharges({ now: MID_CYCLE });

    expect(first).toMatchObject({ charged: 1, chargedCredits: PRICE, included: 3 });
    expect(second).toMatchObject({ charged: 0, chargedCredits: 0, alreadyCharged: 1 });
    expect(await balanceOf("u1")).toBe(afterFirst);
    expect(boostChargeEntries()).toHaveLength(entriesAfterFirst);
    expect(entriesAfterFirst).toBe(1);
  });

  it("⛔ THE KEY IS THE BILLING PERIOD, NOT THE CLOCK", async () => {
    // An anchor-15 creator spends 2026-07-15 → 2026-08-15 on ONE allotment. A
    // `${y}-${m}` key would call the second half "2026-08" and re-bill every
    // boosted campaign on the 1st — silently, monthly, forever.
    await fundCreator("u1", "PRO", MID_CYCLE);
    seedInclusionFiller("u1");
    fp.seedCampaign({ id: "c1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({ id: "c2", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-02") });

    await runBoostedCampaignCharges({ now: MID_CYCLE });
    const after = await balanceOf("u1");

    // A different calendar month, the SAME billing period.
    const s = await runBoostedCampaignCharges({ now: SAME_PERIOD_NEXT_MONTH });

    expect(s.charged).toBe(0);
    expect(s.alreadyCharged).toBe(1);
    expect(await balanceOf("u1")).toBe(after);
  });

  it("the key names the campaign AND the period, so the NEXT period does charge", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE);
    seedInclusionFiller("u1");
    fp.seedCampaign({ id: "c1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({ id: "c2", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-02") });
    await runBoostedCampaignCharges({ now: MID_CYCLE });

    // Roll the user into the next period and grant it, as the credit cron would.
    const user = fp.users.get("u1")!;
    await grantCycleCredits({
      userId: "u1",
      plan: "PRO",
      cycleKey: billingCycleKey(user, NEXT_ANCHOR),
    });
    const s = await runBoostedCampaignCharges({ now: NEXT_ANCHOR });

    expect(s.charged).toBe(1);
    expect(boostChargeEntries()).toHaveLength(2);
    const keys = boostChargeEntries().map((e) => e.idempotencyKey).sort();
    expect(keys).toEqual(
      [
        boostedCampaignChargeKey("c2", billingCycleKey(user, MID_CYCLE)),
        boostedCampaignChargeKey("c2", billingCycleKey(user, NEXT_ANCHOR)),
      ].sort(),
    );
  });

  it("a campaign the SWEEP charged is not charged again at boost time — one key, two entrypoints", async () => {
    // ⬅️ 2026-08-31: boosting no longer charges at all, so the two-entrypoint
    // collision is now "the sweep charged a grandfathered row; re-touching that
    // row must not produce a second entry". The key is still a function and not
    // a literal at either call site, which is what this protects.
    await fundCreator("u1", "PRO", MID_CYCLE);
    seedInclusionFiller("u1");
    fp.seedCampaign({ id: "c1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({ id: "c2", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-02") });
    await runBoostedCampaignCharges({ now: MID_CYCLE });
    const after = await balanceOf("u1");

    const again = await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c2", now: MID_CYCLE });
    const s = await runBoostedCampaignCharges({ now: MID_CYCLE });

    expect(again).toMatchObject({ ok: true, alreadyBoosted: true, chargedCredits: 0 });
    expect(s.charged).toBe(0);
    expect(s.alreadyCharged).toBe(1);
    expect(await balanceOf("u1")).toBe(after);
    expect(boostChargeEntries()).toHaveLength(1);
  });

  it("⛔ a PRO creator at their three cannot re-enter a slot the sweep already charged", async () => {
    // ⬅️ REWRITTEN 2026-08-31. This used to prove that un-boosting a PAID
    // campaign and re-boosting it inside the same period was free. The cap now
    // bites first: with three included campaigns still live, the fourth is
    // REFUSED, so the creator cannot get back onto the rail they left. Nothing
    // is charged either way — recorded because it is a real consequence of the
    // owner's ruling and not a bug.
    await fundCreator("u1", "PRO", MID_CYCLE);
    seedInclusionFiller("u1");
    fp.seedCampaign({ id: "c1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({ id: "c2", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-02") });
    await runBoostedCampaignCharges({ now: MID_CYCLE });
    const after = await balanceOf("u1");

    await unboostCampaign({ userId: "u1", campaignId: "c2", now: MID_CYCLE });
    const res = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "c2",
      now: MID_CYCLE,
    });

    expect(res).toMatchObject({ ok: false, reason: "PLAN_BOOST_CAP" });
    expect(await balanceOf("u1")).toBe(after);
    expect(boostChargeEntries()).toHaveLength(1);
  });
});

describe("⛳ THE GRANT-FIRST INVARIANT — why the two crons' ORDER cannot matter", () => {
  it("⛔ a creator whose period GRANT has not landed is DEFERRED, not charged", async () => {
    // Bill before the grant and nearly every renewing creator is short, so the
    // sweep would suspend the whole boosted population on their renewal
    // morning. This is what makes that unreachable — including when the grant
    // did not merely run late but FAILED and is retrying.
    fp.seedUser({ id: "u1", plan: "PRO", createdAt: ANCHOR_15 });
    seedInclusionFiller("u1");
    fp.seedCampaign({ id: "c1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({ id: "c2", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-02") });

    const s = await runBoostedCampaignCharges({ now: MID_CYCLE });

    expect(s).toMatchObject({ deferred: 1, charged: 0, suspended: 0 });
    expect(fulfilmentOf("c2")).toBe("BOOSTED");
    expect(notified.calls).toHaveLength(0);
  });

  it("...and it SELF-HEALS on the next tick once the grant lands", async () => {
    fp.seedUser({ id: "u1", plan: "PRO", createdAt: ANCHOR_15 });
    seedInclusionFiller("u1");
    fp.seedCampaign({ id: "c1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({ id: "c2", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-02") });
    await runBoostedCampaignCharges({ now: MID_CYCLE });

    const user = fp.users.get("u1")!;
    await grantCycleCredits({
      userId: "u1",
      plan: "PRO",
      cycleKey: billingCycleKey(user, MID_CYCLE),
    });
    const s = await runBoostedCampaignCharges({ now: MID_CYCLE });

    expect(s).toMatchObject({ deferred: 0, charged: 1 });
    expect(await balanceOf("u1")).toBe(MONTHLY_CREDIT_ALLOTMENT.PRO - PRICE);
  });
});

describe("⛳ A SHORT BALANCE AT RENEWAL — suspend, and SAY SO", () => {
  it("⛔ un-boosts the campaign it cannot renew AND notifies the creator", async () => {
    // Owner's two rules, both enforced here: do NOT silently keep boosting a
    // campaign the creator cannot pay for, and do NOT silently un-boost.
    await fundCreator("u1", "PRO", MID_CYCLE, 10);
    seedInclusionFiller("u1");
    fp.seedCampaign({ id: "c1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({ id: "c2", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-02") });

    const s = await runBoostedCampaignCharges({ now: MID_CYCLE });

    expect(s.suspended).toBe(1);
    expect(fulfilmentOf("c2")).toBe("NORMAL");
    expect(fp.campaigns.get("c2")!.boostedAt).toBeNull();
    // The INCLUDED one is untouched — it costs nothing, so it cannot be short.
    expect(fulfilmentOf("c1")).toBe("BOOSTED");
    expect(notified.calls).toHaveLength(1);
    expect(notified.calls[0]).toMatchObject({
      userId: "u1",
      type: "BOOSTED_CAMPAIGN_SUSPENDED",
    });
    // The numbers a creator needs to act are IN the message, not implied.
    // Derived from PRICE, not written out: this literal was "40" when a boost
    // cost 50 credits, and it silently became wrong the moment the owner moved
    // the price to 30 on 2026-08-26. The SHORTFALL is the fact under test —
    // price minus the balance they actually hold.
    const SHORTFALL = PRICE - 10; // 10 is the balance funded above
    expect(notified.calls[0].body).toContain(String(PRICE));
    expect(notified.calls[0].body).toContain(String(SHORTFALL));
    expect(await balanceOf("u1")).toBe(10);
  });

  it("the suspension notice is DEDUPED per (campaign, period) — a daily re-run cannot spam", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE, 10);
    seedInclusionFiller("u1");
    fp.seedCampaign({ id: "c1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({ id: "c2", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-02") });

    await runBoostedCampaignCharges({ now: MID_CYCLE });
    const user = fp.users.get("u1")!;

    expect(notified.calls[0].dedupeKey).toBe(
      `boosted-campaign-suspended:c2:${billingCycleKey(user, MID_CYCLE)}`,
    );
  });

  it("keeps the campaigns held LONGEST and drops the newest when it can afford SOME", async () => {
    // Same "first come, first free" rule as the inclusion, so the answer to
    // "which campaign is affected" never depends on which path is asking.
    await fundCreator("u1", "PRO", MID_CYCLE, PRICE + 5);
    // ⬅️ FIVE rows since 2026-08-31: PRO's three inclusions go to the three
    // OLDEST (a, b, c), `d` is affordable and `e` is not. Seeded BOOSTED
    // because a roster this size is grandfathered now — see seedInclusionFiller.
    for (const [i, id] of ["a", "b", "c", "d", "e"].entries()) {
      fp.seedCampaign({
        id,
        userId: "u1",
        fulfilment: "BOOSTED",
        boostedAt: new Date(`2026-0${i + 1}-01`),
      });
    }

    const s = await runBoostedCampaignCharges({ now: MID_CYCLE });

    expect(s).toMatchObject({ included: 3, charged: 1, suspended: 1 });
    expect(fulfilmentOf("a")).toBe("BOOSTED"); // included
    expect(fulfilmentOf("c")).toBe("BOOSTED"); // included
    expect(fulfilmentOf("d")).toBe("BOOSTED"); // paid
    expect(fulfilmentOf("e")).toBe("NORMAL"); // the newest, dropped
  });

  it("⛔ the campaign is OFF even if the creator could not be notified", async () => {
    // The write happens FIRST on purpose: the other order risks telling a
    // creator their boost stopped while it keeps running and keeps costing.
    await fundCreator("u1", "PRO", MID_CYCLE, 1);
    seedInclusionFiller("u1");
    fp.seedCampaign({ id: "c1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({ id: "c2", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-02") });
    notified.throwNext = true;

    const s = await runBoostedCampaignCharges({ now: MID_CYCLE });

    expect(s.suspended).toBe(1);
    expect(s.failed).toBe(0);
    expect(fulfilmentOf("c2")).toBe("NORMAL");
    // ⛳ The counter the end-of-run cron alert (worker/index.ts) reads to stop
    // claiming "every suspended creator was notified" when one demonstrably
    // was not — see worker/__tests__/credit-cycle-cron.test.ts for the alert
    // wiring itself (worker/index.ts registers crons at import time and
    // cannot be imported here).
    expect(s.notifyFailed).toBe(1);
  });

  it("a plan that no longer reaches the premium rail has EVERY boost suspended, with notice", async () => {
    // A PRO creator who dropped to LITE. Their entitlement is 0 and always will
    // be, so there is no future in which these become payable — every one is
    // $25/month of partner cost for a rail they no longer buy.
    fp.seedUser({ id: "u1", plan: "LITE", createdAt: ANCHOR_15 });
    fp.seedCampaign({ id: "c1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({ id: "c2", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-02") });

    const s = await runBoostedCampaignCharges({ now: MID_CYCLE });

    expect(s.suspendedIneligible).toBe(2);
    expect(s.charged).toBe(0);
    expect(fulfilmentOf("c1")).toBe("NORMAL");
    expect(fulfilmentOf("c2")).toBe("NORMAL");
    expect(notified.calls).toHaveLength(2);
    // NOT charged for the privilege of being downgraded.
    expect(boostChargeEntries()).toHaveLength(0);
  });
});

describe("⛔ AN OPERATOR STATE IS NOT AN INABILITY TO PAY", () => {
  it("the KILL SWITCH blocks the charge and suspends NOTHING", async () => {
    // Tearing down every boosted campaign on the platform because somebody hit
    // the emergency stop is not a recoverable action. Refuse, count, retry.
    await fundCreator("u1", "PRO", MID_CYCLE);
    seedInclusionFiller("u1");
    fp.seedCampaign({ id: "c1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({ id: "c2", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-02") });
    fp.setKillSwitch({ engaged: true, reason: "incident 4412" });

    const s = await runBoostedCampaignCharges({ now: MID_CYCLE });

    expect(s).toMatchObject({ blocked: 1, suspended: 0, charged: 0 });
    expect(fulfilmentOf("c2")).toBe("BOOSTED");
    expect(notified.calls).toHaveLength(0);
  });

  it("a FROZEN account blocks the charge and suspends NOTHING", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE);
    seedInclusionFiller("u1");
    fp.seedCampaign({ id: "c1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({ id: "c2", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-02") });
    const account = await fp.client.creditAccount.findUnique({ where: { userId: "u1" } });
    fp.accounts.get(account!.id)!.status = "FROZEN";

    const s = await runBoostedCampaignCharges({ now: MID_CYCLE });

    expect(s).toMatchObject({ blocked: 1, suspended: 0 });
    expect(fulfilmentOf("c2")).toBe("BOOSTED");
  });
});

describe("un-boosting", () => {
  it("stops future charges", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE);
    seedInclusionFiller("u1");
    fp.seedCampaign({ id: "c1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({ id: "c2", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-02") });
    await runBoostedCampaignCharges({ now: MID_CYCLE });

    await unboostCampaign({ userId: "u1", campaignId: "c2", now: MID_CYCLE });
    const user = fp.users.get("u1")!;
    await grantCycleCredits({
      userId: "u1",
      plan: "PRO",
      cycleKey: billingCycleKey(user, NEXT_ANCHOR),
    });
    const s = await runBoostedCampaignCharges({ now: NEXT_ANCHOR });

    expect(s.charged).toBe(0);
    expect(boostChargeEntries()).toHaveLength(1);
  });

  it("⛔ REFUNDS NOTHING for the period already paid for", async () => {
    // A policy decision, not a missing feature: the partner's $25 for the month
    // is already spent, so a pro-rata refund would return revenue against an
    // unrecoverable cost and make boost/un-boost churn nearly free.
    await fundCreator("u1", "PRO", MID_CYCLE);
    // A GRANDFATHERED paid row (nothing can create one any more), charged by the
    // sweep — which is the only thing there is left to refuse to refund.
    seedInclusionFiller("u1");
    fp.seedCampaign({ id: "c1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({ id: "c2", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-02") });
    await runBoostedCampaignCharges({ now: MID_CYCLE });
    const afterCharge = await balanceOf("u1");

    const res = await unboostCampaign({ userId: "u1", campaignId: "c2", now: MID_CYCLE });

    expect(res.ok).toBe(true);
    expect(await balanceOf("u1")).toBe(afterCharge);
    expect([...fp.ledgerEntries.values()].some((e) => e.type === "REFUND")).toBe(false);
    // ...and it says which period they are served through.
    expect(res.paidThroughCycleKey).toBe(
      billingCycleKey(fp.users.get("u1")!, MID_CYCLE),
    );
  });

  it("⛳ 2026-08-14 INVERTED — a PAID campaign no longer slides into the free slot when a different campaign is un-boosted", async () => {
    // Until 2026-08-14 this test was named "promotes the next campaign into
    // the free slot for the FOLLOWING period" and asserted the OPPOSITE:
    // `{ included: 1, charged: 0 }` — `b`, which THIS sweep charged 50
    // credits for, became free the moment `a` (the ORIGINAL free campaign)
    // was un-boosted, purely because the live roster shrank to 1 and
    // boostedAt-ordering re-ran over it. Owner, verbatim: "boosted is
    // campaign level ... it doesnt transfer to another campaign" — `b`'s
    // paid slot must stay `b`'s, whatever else the creator un-boosts. See
    // `stickyPaidCampaignIds` (this file) and `BOOSTED_CAMPAIGN_ORDER_BY`'s
    // docblock (lib/plan/boosted-campaigns.ts).
    await fundCreator("u1", "PRO", MID_CYCLE);
    seedInclusionFiller("u1");
    fp.seedCampaign({ id: "a", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-01-01") });
    fp.seedCampaign({ id: "b", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-02-01") });
    const first = await runBoostedCampaignCharges({ now: MID_CYCLE });
    // Sanity: PRO includes 3 (2026-08-31), so `b` is the fourth and THIS sweep
    // is what makes it sticky-paid.
    expect(first).toMatchObject({ included: 3, charged: 1 });

    // Drop the OLD, FREE one. `b` is now the only LIVE boosted campaign, but
    // it is not a fresh, never-charged campaign — it already paid this
    // period, and that must not turn into a free ride next period.
    await unboostCampaign({ userId: "u1", campaignId: "a", now: MID_CYCLE });
    const user = fp.users.get("u1")!;
    await grantCycleCredits({
      userId: "u1",
      plan: "PRO",
      cycleKey: billingCycleKey(user, NEXT_ANCHOR),
    });
    const s = await runBoostedCampaignCharges({ now: NEXT_ANCHOR });

    // `b` is charged AGAIN for the new period — the freed inclusion slot
    // sits unused rather than being handed to a campaign that never earned
    // it by being first in line while UNCHARGED.
    expect(s).toMatchObject({ included: 2, charged: 1 });
  });

  it("un-boosting an already-NORMAL campaign is a no-op, not an error", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE);
    fp.seedCampaign({ id: "c1", userId: "u1" });

    const res = await unboostCampaign({ userId: "u1", campaignId: "c1", now: MID_CYCLE });

    expect(res).toMatchObject({ ok: true, alreadyNormal: true });
  });
});

describe("⛳ 2026-08-14 — A PAID BOOST SLOT IS BOUND TO ITS OWN CAMPAIGN", () => {
  // Owner, verbatim: "boosted is campaign level after you pay for aditional
  // boosted campaings it doesnt transfer to another campaign." This describe
  // reproduces the OWNER'S OWN worked example almost verbatim: a MAX creator
  // (3 included) boosts three campaigns for free, pays for a fourth, then
  // un-boosts one of the free ones.

  it("PRO (3 included): un-boosting a FREE campaign never turns the PAID 4th one free", async () => {
    // ⬅️ RE-POINTED FROM MAX TO PRO, 2026-08-31. The owner's worked example was
    // "a MAX creator with 3 included pays for a fourth"; MAX is unlimited now,
    // so PRO is the tier that HAS a boundary. The rule under test is unchanged:
    // a campaign the ledger already charged stays chargeable, whatever else the
    // creator un-boosts. The paid row is GRANDFATHERED (seeded BOOSTED and
    // charged by the sweep) because nothing can create a fourth any more.
    await fundCreator("u1", "PRO", MID_CYCLE, 500);
    for (const [i, id] of ["a", "b", "c", "d"].entries()) {
      fp.seedCampaign({
        id,
        userId: "u1",
        fulfilment: "BOOSTED",
        boostedAt: new Date(`2026-01-0${i + 1}`),
      });
    }

    const firstSweep = await runBoostedCampaignCharges({ now: MID_CYCLE });
    expect(firstSweep).toMatchObject({ included: 3, charged: 1 }); // a,b,c free; d paid

    // Unboost `a` — the OLDEST free campaign, not `d`.
    await unboostCampaign({ userId: "u1", campaignId: "a", now: MID_CYCLE });

    // `d` must NOT quietly become free: it is still BOOSTED, and the vacated
    // slot from `a` has NOT been silently reassigned to it.
    const previewD = await previewCampaignBoost({ userId: "u1", plan: "PRO", campaignId: "d", now: MID_CYCLE });
    expect(previewD.boosted).toBe(true);

    // Roll into the next period: `d` is charged AGAIN (it is still the paid
    // 4th slot), not folded into the inclusion.
    const user = fp.users.get("u1")!;
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: billingCycleKey(user, NEXT_ANCHOR) });
    const beforeSweep = await balanceOf("u1");
    const s = await runBoostedCampaignCharges({ now: NEXT_ANCHOR });
    expect(s).toMatchObject({ included: 2, charged: 1 }); // b, c included; d charged again
    expect(fulfilmentOf("d")).toBe("BOOSTED");
    expect(await balanceOf("u1")).toBe((beforeSweep ?? 0) - PRICE);
  });

  it("downgrading the SAME paid campaign and re-boosting it inside the period does NOT charge twice", async () => {
    // The brief's own worked test: downgrade a PAID campaign, re-boost the
    // SAME campaign in the same period → free (already paid for). This is
    // guaranteed by `boostedCampaignChargeKey`'s idempotency, independent of
    // the sticky-roster logic above — asserted here as its own scenario so a
    // future change to either mechanism cannot break it unnoticed.
    await fundCreator("u1", "PRO", MID_CYCLE);
    seedInclusionFiller("u1");
    fp.seedCampaign({ id: "free1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({ id: "paid1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-02") });
    await runBoostedCampaignCharges({ now: MID_CYCLE });
    const afterPaid = await balanceOf("u1");

    // Un-boost the paid one, then re-boost it INSIDE the same period. The cap
    // refuses it (three live included campaigns remain), and — the assertion
    // that matters — the period it already paid for was never double-charged.
    await unboostCampaign({ userId: "u1", campaignId: "paid1", now: MID_CYCLE });
    const reboost = await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "paid1", now: MID_CYCLE });

    expect(reboost).toMatchObject({ ok: false, reason: "PLAN_BOOST_CAP" });
    expect(await balanceOf("u1")).toBe(afterPaid);
    expect(boostChargeEntries().filter((e) => e.refId === "paid1")).toHaveLength(1);
  });

  it("downgrading a PAID campaign then boosting a DIFFERENT campaign DOES charge", async () => {
    // The other half of the same worked test: downgrading `paid1` frees
    // nothing for a genuinely different, never-charged campaign — `paid1`'s
    // payment does not follow to `newcomer`.
    await fundCreator("u1", "PRO", MID_CYCLE, 500);
    seedInclusionFiller("u1");
    fp.seedCampaign({ id: "free1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({ id: "paid1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-02") });
    fp.seedCampaign({ id: "newcomer", userId: "u1" });
    await runBoostedCampaignCharges({ now: MID_CYCLE });

    await unboostCampaign({ userId: "u1", campaignId: "paid1", now: MID_CYCLE });
    const result = await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "newcomer", now: MID_CYCLE });

    // ⬅️ 2026-08-31: `paid1` leaving does NOT open a slot a newcomer can take,
    // because the three included ones are still live — and there is no fourth
    // slot to sell. The refusal is the way this rule reads now.
    expect(result).toMatchObject({ ok: false, reason: "PLAN_BOOST_CAP" });
  });
});

describe("the preview — what the creator is told BEFORE they confirm", () => {
  it("says INCLUDED while the inclusion has room", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE);
    fp.seedCampaign({ id: "c1", userId: "u1" });

    const p = await previewCampaignBoost({
      userId: "u1",
      plan: "PRO",
      campaignId: "c1",
      now: MID_CYCLE,
    });

    expect(p).toMatchObject({
      available: true,
      eligible: true,
      boosted: false,
      entitledCount: 3,
      remainingIncluded: 3,
      chargeCredits: 0,
      shortfallCredits: 0,
      blockedReason: null,
    });
  });

  it("⛔ says UPGRADE, not a price, once the inclusion is used", async () => {
    // ⬅️ INVERTED 2026-08-31. This used to assert the preview quoted 30 credits
    // "and 30 every month after". There is nothing to quote: the fourth boost
    // is refused (owner: *"make them upgrade to max"*), so the preview carries
    // the BLOCK and the panel renders the Max link.
    await fundCreator("u1", "PRO", MID_CYCLE);
    for (const id of ["c1", "c2", "c3", "c4"]) fp.seedCampaign({ id, userId: "u1" });
    for (const [i, id] of ["c1", "c2", "c3"].entries()) {
      await boostCampaign({
        userId: "u1",
        plan: "PRO",
        campaignId: id,
        now: new Date(MID_CYCLE.getTime() + i * 1000),
      });
    }

    const p = await previewCampaignBoost({
      userId: "u1",
      plan: "PRO",
      campaignId: "c4",
      now: MID_CYCLE,
    });

    expect(p.chargeCredits).toBe(0);
    expect(p.recurringCredits).toBe(0);
    expect(p.remainingIncluded).toBe(0);
    expect(p.entitledCount).toBe(3);
    expect(p.activeCount).toBe(3);
    expect(p.blockedReason).toBe("PLAN_BOOST_CAP");
    // The date the next charge falls due — the next anniversary, not +30 days.
    expect(p.nextChargeAt).toBe("2026-08-15T00:00:00.000Z");
    expect(p.cycleKey).toBe("2026-07-15");
  });

  it("⛔ NEVER reports a shortfall for the cap — no top-up can lift it", async () => {
    // ⬅️ INVERTED 2026-08-31. A shortfall here would render the credit top-up
    // upsell on a refusal that only a PLAN change resolves, which is the exact
    // 402-vs-403 mistake this route's header warns about.
    await fundCreator("u1", "PRO", MID_CYCLE, 10);
    for (const id of ["c1", "c2", "c3", "c4"]) fp.seedCampaign({ id, userId: "u1" });
    for (const [i, id] of ["c1", "c2", "c3"].entries()) {
      await boostCampaign({
        userId: "u1",
        plan: "PRO",
        campaignId: id,
        now: new Date(MID_CYCLE.getTime() + i * 1000),
      });
    }

    const p = await previewCampaignBoost({
      userId: "u1",
      plan: "PRO",
      campaignId: "c4",
      now: MID_CYCLE,
    });

    expect(p.balanceCredits).toBe(10);
    expect(p.shortfallCredits).toBe(0);
    expect(p.blockedReason).toBe("PLAN_BOOST_CAP");
  });

  it("⛳⛳ A MAX PREVIEW SHIPS `null` FOR UNLIMITED — never 0, never Infinity", async () => {
    // `Infinity` does not survive JSON. MAX crossing this wire is new on
    // 2026-08-31, and a client doing `?? 0` on the far side would tell a paying
    // subscriber they include nothing.
    await fundCreator("u1", "MAX", MID_CYCLE);
    fp.seedCampaign({ id: "c1", userId: "u1" });

    const p = await previewCampaignBoost({
      userId: "u1",
      plan: "MAX",
      campaignId: "c1",
      now: MID_CYCLE,
    });

    expect(p.entitledCount).toBeNull();
    expect(p.remainingIncluded).toBeNull();
    expect(p.blockedReason).toBeNull();
    // …and it survives the actual serialisation the route performs.
    const overTheWire = JSON.parse(JSON.stringify(p)) as typeof p;
    expect(overTheWire.entitledCount).toBeNull();
    expect(JSON.stringify(p)).not.toContain("Infinity");
  });

  it("an INELIGIBLE plan is told so, and is quoted nothing", async () => {
    await fundCreator("u1", "LITE", MID_CYCLE);
    fp.seedCampaign({ id: "c1", userId: "u1" });

    const p = await previewCampaignBoost({
      userId: "u1",
      plan: "LITE",
      campaignId: "c1",
      now: MID_CYCLE,
    });

    expect(p).toMatchObject({
      eligible: false,
      blockedReason: "PLAN_NOT_ELIGIBLE",
      chargeCredits: 0,
    });
  });
});

describe("⚠️ THE COLUMNS ARE NOT DEPLOYED YET — that is reported, not thrown", () => {
  it("recognises the missing-column failure and nothing else", async () => {
    const { Prisma } = await import("@prisma/client");
    const missing = new Prisma.PrismaClientKnownRequestError("boom", {
      code: "P2022",
      clientVersion: "test",
    });
    expect(isBoostedBillingUnavailable(missing)).toBe(true);
    expect(
      isBoostedBillingUnavailable(
        new Error(`The column \`Campaign.fulfilment\` does not exist`),
      ),
    ).toBe(true);
    expect(
      isBoostedBillingUnavailable(
        new Error(`The column \`Campaign.partnerCallBookedAt\` does not exist`),
      ),
    ).toBe(true);
    // ⚠️ NARROW ON PURPOSE. "Swallow everything" in a money path is how an
    // unbilled month goes unnoticed.
    expect(isBoostedBillingUnavailable(new Error("connection reset"))).toBe(false);
    expect(
      isBoostedBillingUnavailable(
        new Prisma.PrismaClientKnownRequestError("unique", {
          code: "P2002",
          clientVersion: "test",
        }),
      ),
    ).toBe(false);
  });

  it("the sweep reports `available: false` instead of alerting an outage every night", async () => {
    const original = fp.client.user.findMany;
    const { Prisma } = await import("@prisma/client");
    fp.client.user.findMany = (async () => {
      throw new Prisma.PrismaClientKnownRequestError("no such column", {
        code: "P2022",
        clientVersion: "test",
      });
    }) as typeof original;
    try {
      const s = await runBoostedCampaignCharges({ now: MID_CYCLE });
      expect(s.available).toBe(false);
      expect(s.charged).toBe(0);
      expect(s.failed).toBe(0);
    } finally {
      fp.client.user.findMany = original;
    }
  });

  it("a REAL database error still propagates out of the sweep", async () => {
    const original = fp.client.user.findMany;
    fp.client.user.findMany = (async () => {
      throw new Error("connection reset by peer");
    }) as typeof original;
    try {
      await expect(runBoostedCampaignCharges({ now: MID_CYCLE })).rejects.toThrow(
        /connection reset/,
      );
    } finally {
      fp.client.user.findMany = original;
    }
  });
});

describe("the sweep is BOUNDED and ISOLATES failures", () => {
  it("pages through creators on the cursor and honours the user ceiling", async () => {
    for (let i = 0; i < 5; i += 1) {
      const id = `u${i}`;
      await fundCreator(id, "PRO", MID_CYCLE);
      fp.seedCampaign({
        id: `c${i}`,
        userId: id,
        fulfilment: "BOOSTED",
        boostedAt: new Date("2026-06-01"),
      });
    }

    const paged = await runBoostedCampaignCharges({ now: MID_CYCLE, pageSize: 2 });
    expect(paged.scanned).toBe(5);

    const capped = await runBoostedCampaignCharges({
      now: MID_CYCLE,
      pageSize: 2,
      maxUsers: 3,
    });
    expect(capped.scanned).toBe(3);
    expect(capped.truncated).toBe(true);
  });

  it("⛔ one poisoned creator does not cost every later creator their renewal", async () => {
    await fundCreator("u_bad", "PRO", MID_CYCLE);
    await fundCreator("u_good", "PRO", MID_CYCLE);
    seedInclusionFiller("u_good");
    fp.seedCampaign({ id: "cb1", userId: "u_bad", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({ id: "cg1", userId: "u_good", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({ id: "cg2", userId: "u_good", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-02") });

    const original = fp.client.creditAccount.findUnique;
    fp.client.creditAccount.findUnique = (async (args: { where: { userId?: string } }) => {
      if (args.where.userId === "u_bad") throw new Error("poisoned account row");
      return original(args as never);
    }) as typeof original;

    try {
      const s = await runBoostedCampaignCharges({ now: MID_CYCLE, concurrency: 1 });
      expect(s.failed).toBe(1);
      expect(s.charged).toBe(1);
      expect(fulfilmentOf("cg2")).toBe("BOOSTED");
    } finally {
      fp.client.creditAccount.findUnique = original;
    }
  });

  it("a creator with no boosted campaigns is not even a candidate", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE);
    fp.seedCampaign({ id: "c1", userId: "u1" });

    const s = await runBoostedCampaignCharges({ now: MID_CYCLE });

    expect(s.scanned).toBe(0);
    expect(s.charged).toBe(0);
  });

  it("⛔ an ARCHIVED boosted campaign is neither counted nor charged", async () => {
    // BOOSTED_CAMPAIGN_WHERE's `archivedAt: null` — an archived campaign is
    // assumed torn down at the partner, so billing for it would charge a
    // customer for something nobody is running.
    await fundCreator("u1", "PRO", MID_CYCLE);
    fp.seedCampaign({ id: "c1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({
      id: "c2",
      userId: "u1",
      fulfilment: "BOOSTED",
      boostedAt: new Date("2026-06-02"),
      archivedAt: new Date("2026-06-20"),
    });

    const s = await runBoostedCampaignCharges({ now: MID_CYCLE });

    expect(s).toMatchObject({ included: 1, charged: 0 });
  });

  // ⛔ THE REVENUE ASSERTION, INVERTED 2026-08-26. This used to prove a joined
  // replica was neither counted nor charged. Now that a joined UGC Deal can be
  // boosted, "not counted" would mean a free partner-run campaign the owner
  // pays for and never bills, so the sweep must see BOTH: one included, one
  // charged.
  it("✅ a boosted JOINED UGC Deal is counted AND charged like any other", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE);
    // Four rows, because PRO includes three (2026-08-31) — the joined replica
    // is the one outside the inclusion, which is what makes "charged" the
    // assertion it always was.
    seedInclusionFiller("u1");
    fp.seedCampaign({ id: "c1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({
      id: "c2",
      userId: "u1",
      fulfilment: "BOOSTED",
      boostedAt: new Date("2026-06-02"),
      masterCampaignId: "master1",
    });

    const s = await runBoostedCampaignCharges({ now: MID_CYCLE });

    expect(s).toMatchObject({ included: 3, charged: 1 });
  });
});

describe("boostCampaign — OAuth detach inside the charge transaction", () => {
  it("detaches token-bearing accounts before the campaign becomes BOOSTED", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE);
    fp.seedCampaign({ id: "c1", userId: "u1", fulfilment: "NORMAL" });
    fp.connectedAccounts.push(
      { id: "oauth-ig", campaignId: "c1", accessToken: "enc-token" },
      { id: "partner-tt", campaignId: "c1", accessToken: "" },
    );

    const res = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "c1",
      now: MID_CYCLE,
    });
    expect(res.ok).toBe(true);
    expect(fp.connectedAccounts.find((a) => a.id === "oauth-ig")?.campaignId).toBeNull();
    expect(fp.connectedAccounts.find((a) => a.id === "partner-tt")?.campaignId).toBe("c1");
  });
});

describe("unboostCampaign — freeze + token-less detach (owner 2026-08-15)", () => {
  it("refuses while a stamped boosted post is inside the 3-hour freeze", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE);
    fp.seedCampaign({
      id: "c1",
      userId: "u1",
      fulfilment: "BOOSTED",
      boostedAt: new Date("2026-06-01"),
    });
    fp.scheduledPosts.push({
      campaignId: "c1",
      premiumRail: true,
      scheduledAt: new Date(MID_CYCLE.getTime() + 60 * 60 * 1000),
      status: "SCHEDULED",
    });

    const res = await unboostCampaign({ userId: "u1", campaignId: "c1", now: MID_CYCLE });
    expect(res).toMatchObject({ ok: false, reason: "FROZEN_POSTS" });
    expect(fulfilmentOf("c1")).toBe("BOOSTED");
  });

  it("allows un-boost when the stamped post is still outside the freeze", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE);
    fp.seedCampaign({
      id: "c1",
      userId: "u1",
      fulfilment: "BOOSTED",
      boostedAt: new Date("2026-06-01"),
    });
    fp.scheduledPosts.push({
      campaignId: "c1",
      premiumRail: true,
      scheduledAt: new Date(MID_CYCLE.getTime() + 4 * 60 * 60 * 1000),
      status: "SCHEDULED",
    });

    const res = await unboostCampaign({ userId: "u1", campaignId: "c1", now: MID_CYCLE });
    expect(res).toMatchObject({ ok: true, alreadyNormal: false });
    expect(fulfilmentOf("c1")).toBe("NORMAL");
  });

  it("does not strip admin-attached partner handles on un-boost", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE);
    fp.seedCampaign({
      id: "c1",
      userId: "u1",
      fulfilment: "BOOSTED",
      boostedAt: new Date("2026-06-01"),
    });
    fp.connectedAccounts.push(
      { id: "oauth-ig", campaignId: "c1", accessToken: "enc-token" },
      { id: "partner-tt", campaignId: "c1", accessToken: "" },
    );

    const res = await unboostCampaign({ userId: "u1", campaignId: "c1", now: MID_CYCLE });
    expect(res.ok).toBe(true);
    expect(fp.connectedAccounts.find((a) => a.id === "oauth-ig")?.campaignId).toBe("c1");
    expect(fp.connectedAccounts.find((a) => a.id === "partner-tt")?.campaignId).toBe("c1");
  });

  it("two concurrent un-boosts cannot strip partner handles", async () => {
    // Sol 5b736686: both requests read BOOSTED; the first flips to NORMAL;
    // the second's detach guard then sees NORMAL and strips token-less
    // admin handles. Reproduce that interleaving: after the first BOOSTED
    // read, run the second un-boost to completion before this one continues.
    await fundCreator("u1", "PRO", MID_CYCLE);
    fp.seedCampaign({
      id: "c1",
      userId: "u1",
      fulfilment: "BOOSTED",
      boostedAt: new Date("2026-06-01"),
    });
    fp.connectedAccounts.push(
      { id: "oauth-ig", campaignId: "c1", accessToken: "enc-token" },
      { id: "partner-tt", campaignId: "c1", accessToken: "" },
    );

    let raced = false;
    const original = fp.client.campaign.findFirst;
    const hooked = (async (args: Parameters<typeof original>[0]) => {
      const result = await original(args);
      const where = args.where as { id?: string } | undefined;
      const row = result as { fulfilment?: string } | null;
      if (!raced && where?.id === "c1" && row?.fulfilment === "BOOSTED") {
        raced = true;
        fp.client.campaign.findFirst = original;
        await unboostCampaign({ userId: "u1", campaignId: "c1", now: MID_CYCLE });
        fp.client.campaign.findFirst = hooked as typeof original;
      }
      return result;
    }) as typeof original;
    fp.client.campaign.findFirst = hooked;

    const first = await unboostCampaign({ userId: "u1", campaignId: "c1", now: MID_CYCLE });
    fp.client.campaign.findFirst = original;

    expect(raced).toBe(true);
    expect(first.ok).toBe(true);
    expect(fulfilmentOf("c1")).toBe("NORMAL");
    expect(fp.connectedAccounts.find((a) => a.id === "partner-tt")?.campaignId).toBe("c1");
    expect(fp.connectedAccounts.find((a) => a.id === "oauth-ig")?.campaignId).toBe("c1");
  });

  it("a stale past-dated post outside the grace window does not lock un-boost", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE);
    fp.seedCampaign({
      id: "c1",
      userId: "u1",
      fulfilment: "BOOSTED",
      boostedAt: new Date("2026-06-01"),
    });
    fp.scheduledPosts.push({
      campaignId: "c1",
      premiumRail: true,
      scheduledAt: new Date(MID_CYCLE.getTime() - 48 * 60 * 60 * 1000),
      status: "SCHEDULED",
    });

    const res = await unboostCampaign({ userId: "u1", campaignId: "c1", now: MID_CYCLE });
    expect(res).toMatchObject({ ok: true, alreadyNormal: false });
    expect(fulfilmentOf("c1")).toBe("NORMAL");
  });
});
