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
  stickyPaidCampaignIds,
  unboostCampaign,
} from "@/lib/plan/boosted-campaign-billing";
import {
  BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
  boostedCampaignChargeKey,
} from "@/lib/plan/boosted-campaigns";
import { loadBoostedCoverageForUser } from "@/lib/plan/boosted-coverage";
import { grantCreditsOnPlanActivation } from "@/lib/credits/activation";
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
  it("re-proves a real ADMIN as MAX inside the transaction", async () => {
    await fundCreator("admin", "MAX", MID_CYCLE);
    Object.assign(fp.users.get("admin")!, { plan: "LITE", adminRole: "ADMIN" });
    fp.seedCampaign({ id: "admin-campaign", userId: "admin" });

    const res = await boostCampaign({
      userId: "admin",
      plan: "MAX",
      campaignId: "admin-campaign",
      now: MID_CYCLE,
    });

    expect(res.ok).toBe(true);
    expect(fulfilmentOf("admin-campaign")).toBe("BOOSTED");
  });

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

  it("⛔ the SECOND boost on PRO costs 50 credits, and the campaign only flips if it paid", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE);
    fp.seedCampaign({ id: "c1", userId: "u1" });
    fp.seedCampaign({ id: "c2", userId: "u1" });
    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c1", now: MID_CYCLE });
    const before = (await balanceOf("u1"))!;

    const res = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "c2",
      now: MID_CYCLE,
    });

    expect(res).toMatchObject({ ok: true, chargedCredits: PRICE, withinInclusion: false });
    expect(await balanceOf("u1")).toBe(before - PRICE);
    expect(fulfilmentOf("c2")).toBe("BOOSTED");
    const paidAlert = alerted.calls.find((c) => c.entityId === "c2");
    expect(paidAlert).toMatchObject({
      severity: "ERROR",
      code: "CAMPAIGN_BOOSTED_NEEDS_ACCOUNT_ATTACH",
    });
  });

  it("⛳⛳ MAX IS 3 FREE THEN SOLD, AND NEVER REFUSED — the 4th and 5th cost 30 each", async () => {
    // Owner, 2026-09-01, verbatim: *"for the max bounds I mean 3 boosted ugc
    // deals are included in the subscription, and the user can spend credits
    // to do new ones for unlimited amount after that theres no cap of how many
    // they can pay for"*.
    //
    // ⛔ THIS TEST USED TO ASSERT `[0, 0, 0, 0, 0]`. A revision earlier the
    // same day set MAX's INCLUSION to `Infinity` as well as its ceiling, so
    // every MAX boost took the free branch: nothing was ever debited and the
    // $25/month partner cost had no upper bound. THREE facts have to hold at
    // once and this walks all three, because collapsing them is exactly how
    // that shipped:
    //   1. the first three are FREE (the inclusion),
    //   2. the fourth and fifth are CHARGED (there is no ceiling to refuse at),
    //   3. nothing is ever `PLAN_BOOST_CAP` (MAX's ceiling is Infinity).
    await fundCreator("u1", "MAX", MID_CYCLE);
    const ids = ["c1", "c2", "c3", "c4", "c5"];
    for (const id of ids) fp.seedCampaign({ id, userId: "u1" });

    const before = (await balanceOf("u1"))!;
    const charged: Array<number | string> = [];
    for (const [i, id] of ids.entries()) {
      const res = await boostCampaign({
        userId: "u1",
        plan: "MAX",
        campaignId: id,
        // Distinct instants so boostedAt orders them — same period.
        now: new Date(MID_CYCLE.getTime() + i * 1000),
      });
      charged.push(res.ok ? res.chargedCredits : res.reason);
    }

    expect(charged).toEqual([0, 0, 0, PRICE, PRICE]);
    // The debit is REAL, not just a reported number.
    expect(await balanceOf("u1")).toBe(before - 2 * PRICE);
    // All five are actually boosted — the paid band is a price, never a refusal.
    for (const id of ids) expect(fulfilmentOf(id)).toBe("BOOSTED");

    // ⛳ AND EACH PAID ONE CARRIES ITS (campaign, period) IDEMPOTENCY KEY, so
    // the monthly sweep in this same period writes nothing a second time.
    const user = fp.users.get("u1")!;
    expect(boostChargeEntries().map((e) => e.idempotencyKey).sort()).toEqual(
      [
        boostedCampaignChargeKey("c4", billingCycleKey(user, MID_CYCLE)),
        boostedCampaignChargeKey("c5", billingCycleKey(user, MID_CYCLE)),
      ].sort(),
    );
  });

  it("⛔⛔ PRO'S CEILING IS 3: 1 free, 2 SOLD, and the 4th REFUSED", async () => {
    // Owner, 2026-08-31, verbatim: *"no for pro it's 1 boosted campaign
    // included, with a ceiling of 3"*. All three facts in one walk, because
    // the failure mode that shipped once was collapsing them into one number.
    await fundCreator("u1", "PRO", MID_CYCLE, 500);
    for (const id of ["c1", "c2", "c3", "c4"]) fp.seedCampaign({ id, userId: "u1" });

    const outcomes: Array<number | string> = [];
    for (const [i, id] of ["c1", "c2", "c3", "c4"].entries()) {
      const res = await boostCampaign({
        userId: "u1",
        plan: "PRO",
        campaignId: id,
        now: new Date(MID_CYCLE.getTime() + i * 1000),
      });
      outcomes.push(res.ok ? res.chargedCredits : res.reason);
    }

    expect(outcomes).toEqual([0, PRICE, PRICE, "PLAN_BOOST_CAP"]);
    // ⛳ AND THE 4th IS STILL NORMAL. A refusal that left the campaign boosted
    // would be a free partner-run campaign the owner pays $25/month for.
    expect(fulfilmentOf("c4")).not.toBe("BOOSTED");
  });

  it("⛔⛔ THE BOOST-TIME DEBIT CARRIES ITS IDEMPOTENCY KEY — asserted on the source", () => {
    // A monthly charge that runs twice is theft. The BEHAVIOUR is covered by
    // "re-boosting inside the period does NOT charge twice" below; this reads
    // the source because the way that protection disappears is somebody
    // deleting the `idempotencyKey:` line while the happy path still passes.
    // A revision once deleted the whole debit block and left this note behind
    // as prose — prose has outranked real code in this repo before.
    const src = fs.readFileSync(
      path.join(process.cwd(), "lib/plan/boosted-campaign-billing.ts"),
      "utf8",
    );
    const debit = src.slice(src.indexOf("export async function boostCampaign"));
    const call = debit.slice(debit.indexOf("debitCreditsInTx("));
    expect(call.slice(0, 600)).toContain(
      "idempotencyKey: boostedCampaignChargeKey(campaign.id, cycleKey)",
    );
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

  it("⛔ a SHORT balance refuses the boost and changes NOTHING", async () => {
    // Charge-and-flip commit together or neither does. A refusal that left the
    // campaign BOOSTED would be the exact unbilled-cost leak the split exists
    // to close.
    await fundCreator("u1", "PRO", MID_CYCLE, 10);
    fp.seedCampaign({ id: "c1", userId: "u1" });
    fp.seedCampaign({ id: "c2", userId: "u1" });
    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c1", now: MID_CYCLE });

    const res = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "c2",
      now: MID_CYCLE,
    });

    expect(res).toMatchObject({
      ok: false,
      reason: "INSUFFICIENT_CREDITS",
      shortfallCredits: PRICE - 10,
    });
    expect(fulfilmentOf("c2")).toBe("NORMAL");
    expect(await balanceOf("u1")).toBe(10);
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
    expect(boostChargeEntries()).toHaveLength(1);
  });
});

describe("real ADMIN recurring boost retention", () => {
  it("does not suspend an admin's boost because the stored creator plan is LITE", async () => {
    await fundCreator("admin", "MAX", MID_CYCLE);
    Object.assign(fp.users.get("admin")!, { plan: "LITE", adminRole: "ADMIN" });
    fp.seedCampaign({ id: "admin-live", userId: "admin", fulfilment: "BOOSTED", boostedAt: MID_CYCLE });

    const summary = await runBoostedCampaignCharges({ now: MID_CYCLE });

    expect(summary.suspendedIneligible).toBe(0);
    expect(fulfilmentOf("admin-live")).toBe("BOOSTED");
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
    fp.seedCampaign({ id: "c1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({ id: "c2", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-02") });

    const first = await runBoostedCampaignCharges({ now: MID_CYCLE });
    const afterFirst = await balanceOf("u1");
    const entriesAfterFirst = boostChargeEntries().length;

    const second = await runBoostedCampaignCharges({ now: MID_CYCLE });

    expect(first).toMatchObject({ charged: 1, chargedCredits: PRICE, included: 1 });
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

  it("a boost charged AT boost time is not charged AGAIN by the same period's sweep", async () => {
    // The two entrypoints derive the same key, which is the whole reason the
    // key is a function and not a literal at either call site.
    await fundCreator("u1", "PRO", MID_CYCLE);
    fp.seedCampaign({ id: "c1", userId: "u1" });
    fp.seedCampaign({ id: "c2", userId: "u1" });
    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c1", now: MID_CYCLE });
    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c2", now: MID_CYCLE });
    const after = await balanceOf("u1");

    const s = await runBoostedCampaignCharges({ now: MID_CYCLE });

    expect(s.charged).toBe(0);
    expect(s.alreadyCharged).toBe(1);
    expect(await balanceOf("u1")).toBe(after);
  });

  it("re-boosting inside a period already paid for is FREE — the period was bought", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE);
    fp.seedCampaign({ id: "c1", userId: "u1" });
    fp.seedCampaign({ id: "c2", userId: "u1" });
    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c1", now: MID_CYCLE });
    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c2", now: MID_CYCLE });
    const after = await balanceOf("u1");

    await unboostCampaign({ userId: "u1", campaignId: "c2", now: MID_CYCLE });
    const res = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "c2",
      now: MID_CYCLE,
    });

    expect(res).toMatchObject({ ok: true });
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
    fp.seedCampaign({ id: "c1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({ id: "c2", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-02") });

    const s = await runBoostedCampaignCharges({ now: MID_CYCLE });

    expect(s).toMatchObject({ deferred: 1, charged: 0, suspended: 0 });
    expect(fulfilmentOf("c2")).toBe("BOOSTED");
    expect(notified.calls).toHaveLength(0);
  });

  it("...and it SELF-HEALS on the next tick once the grant lands", async () => {
    fp.seedUser({ id: "u1", plan: "PRO", createdAt: ANCHOR_15 });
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

// ⛳⛳ OWNER, 2026-10-19 (to a creator asking if a lapsed Pro loses the boosted
// deal): "naw it'll just be there but u cant post more vids unless u switch it
// back to normal campaign". The sweep NEVER switches a deal to NORMAL any more:
// a short balance marks a PAID deal unpaid, a lapsed plan leaves every deal
// uncovered, and both stay BOOSTED with their accounts, posts and history.
// Coverage is read through the same function every door uses.
const coveredIds = async (userId: string, now: Date) =>
  [...((await loadBoostedCoverageForUser(userId, now))?.covered ?? [])].sort();

describe("⛳ A SHORT BALANCE AT RENEWAL — block Boosted posting, keep the deal, and SAY SO", () => {
  it("⛔ keeps the deal it cannot renew BOOSTED, marks it unpaid, and notifies the creator", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE, 10);
    fp.seedCampaign({ id: "c1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({ id: "c2", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-02") });

    const s = await runBoostedCampaignCharges({ now: MID_CYCLE });

    expect(s.suspended).toBe(1);
    // RED BEFORE 2026-10-19: this read "NORMAL" and boostedAt was null.
    expect(fulfilmentOf("c2")).toBe("BOOSTED");
    expect(fp.campaigns.get("c2")!.boostedAt).toEqual(new Date("2026-06-02"));
    expect(fp.campaigns.get("c2")!.boostUnpaidAt).toEqual(MID_CYCLE);
    expect(fulfilmentOf("c1")).toBe("BOOSTED");
    // The included deal is covered; the unpaid one is not.
    expect(await coveredIds("u1", MID_CYCLE)).toEqual(["c1"]);
    expect(notified.calls).toHaveLength(1);
    expect(notified.calls[0]).toMatchObject({ userId: "u1", type: "BOOSTED_CAMPAIGN_SUSPENDED" });
    // The numbers a creator needs to act are IN the message, derived from PRICE.
    const SHORTFALL = PRICE - 10;
    expect(notified.calls[0].body).toContain(String(PRICE));
    expect(notified.calls[0].body).toContain(String(SHORTFALL));
    expect(notified.calls[0].body).toContain("switch it to normal posting");
    expect(notified.calls[0].body).not.toMatch(/premium|boosted campaign|partner rail/i);
    expect(await balanceOf("u1")).toBe(10);
  });

  it("retries daily, and the first renewal that goes through restores Boosted posting with no other action", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE, 10);
    fp.seedCampaign({ id: "c1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({ id: "c2", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-02") });
    await runBoostedCampaignCharges({ now: MID_CYCLE });

    // Still short the next day: still unpaid, and not counted as a NEW event.
    const nextDay = new Date(MID_CYCLE.getTime() + 86_400_000);
    expect(await runBoostedCampaignCharges({ now: nextDay })).toMatchObject({ suspended: 0, charged: 0 });
    expect(fp.campaigns.get("c2")!.boostUnpaidAt).toEqual(MID_CYCLE);

    // Topped up: the next tick charges, clears the mark, and the deal is covered.
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "manual-topup", credits: PRICE });
    const dayAfter = new Date(nextDay.getTime() + 86_400_000);
    expect(await runBoostedCampaignCharges({ now: dayAfter })).toMatchObject({ charged: 1 });
    expect(fp.campaigns.get("c2")!.boostUnpaidAt).toBeNull();
    expect(fulfilmentOf("c2")).toBe("BOOSTED");
    expect(await coveredIds("u1", dayAfter)).toEqual(["c1", "c2"]);
  });

  it("the notice is DEDUPED per (campaign, period) — a daily re-run cannot spam", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE, 10);
    fp.seedCampaign({ id: "c1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({ id: "c2", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-02") });

    await runBoostedCampaignCharges({ now: MID_CYCLE });
    const user = fp.users.get("u1")!;

    expect(notified.calls[0].dedupeKey).toBe(
      `boosted-campaign-suspended:c2:${billingCycleKey(user, MID_CYCLE)}`,
    );
  });

  it("keeps the deals held LONGEST covered when it can afford SOME", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE, PRICE + 5);
    fp.seedCampaign({ id: "a", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-01-01") });
    fp.seedCampaign({ id: "b", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-02-01") });
    fp.seedCampaign({ id: "c", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-03-01") });

    const s = await runBoostedCampaignCharges({ now: MID_CYCLE });

    expect(s).toMatchObject({ included: 1, charged: 1, suspended: 1 });
    expect(["a", "b", "c"].map(fulfilmentOf)).toEqual(["BOOSTED", "BOOSTED", "BOOSTED"]);
    expect(await coveredIds("u1", MID_CYCLE)).toEqual(["a", "b"]);
  });

  it("⛔ the deal is still marked unpaid even if the creator could not be notified", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE, 1);
    fp.seedCampaign({ id: "c1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({ id: "c2", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-02") });
    notified.throwNext = true;

    const s = await runBoostedCampaignCharges({ now: MID_CYCLE });

    expect(s.suspended).toBe(1);
    expect(s.failed).toBe(0);
    expect(fp.campaigns.get("c2")!.boostUnpaidAt).not.toBeNull();
    // The counter the end-of-run cron alert (worker/index.ts) reads.
    expect(s.notifyFailed).toBe(1);
  });

  it("⛳ a plan that no longer reaches Boosted posting KEEPS every deal boosted, charges nothing, and says so", async () => {
    // A PRO creator who dropped to LITE. RED BEFORE 2026-10-19: both deals
    // were rewritten to NORMAL with boostedAt cleared.
    fp.seedUser({ id: "u1", plan: "LITE", createdAt: ANCHOR_15 });
    fp.seedCampaign({ id: "c1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({ id: "c2", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-02") });

    const s = await runBoostedCampaignCharges({ now: MID_CYCLE });

    expect(s.suspendedIneligible).toBe(2);
    expect(s.charged).toBe(0);
    expect(fulfilmentOf("c1")).toBe("BOOSTED");
    expect(fulfilmentOf("c2")).toBe("BOOSTED");
    expect(fp.campaigns.get("c1")!.boostedAt).toEqual(new Date("2026-06-01"));
    expect(await coveredIds("u1", MID_CYCLE)).toEqual([]);
    expect(notified.calls).toHaveLength(2);
    expect(notified.calls[0].body).toContain("Switch it to normal posting");
    expect(notified.calls[0].body).toContain("upgrade");
    expect(boostChargeEntries()).toHaveLength(0);

    // ⛳ THE PLAN COMES BACK (LITE → PRO): both deals work again with no
    // action, because they never left BOOSTED and kept their place in the
    // queue. c1 is the included one at once. c2 sits in PRO's paid band and
    // was never charged, so (decided 2026-10-19 repair, F8) it waits for its
    // charge instead of posting free until the sweep runs; the next sweep
    // charges it and it is covered.
    await fundCreator("u1", "PRO", MID_CYCLE);
    expect(await coveredIds("u1", MID_CYCLE)).toEqual(["c1"]);
    expect([...((await loadBoostedCoverageForUser("u1", MID_CYCLE))?.unpaid ?? [])]).toEqual(["c2"]);
    const back = await runBoostedCampaignCharges({ now: MID_CYCLE });
    expect(back.charged).toBe(1);
    expect(await coveredIds("u1", MID_CYCLE)).toEqual(["c1", "c2"]);
  });

  it("⛔ a paid deal past the plan's CEILING (MAX → PRO with 4) is neither charged nor covered", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE, 500);
    for (const [i, id] of ["a", "b", "c", "d"].entries()) {
      fp.seedCampaign({ id, userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date(2026, 0, i + 1) });
    }

    const s = await runBoostedCampaignCharges({ now: MID_CYCLE });

    // 1 included, 2 paid inside PRO's ceiling of 3, the 4th past it.
    expect(s).toMatchObject({ included: 1, charged: 2, overCeiling: 1 });
    expect(boostChargeEntries().map((e) => e.refId).sort()).toEqual(["b", "c"]);
    expect(fulfilmentOf("d")).toBe("BOOSTED");
    expect(await coveredIds("u1", MID_CYCLE)).toEqual(["a", "b", "c"]);
  });
});

describe("⛔ AN OPERATOR STATE IS NOT AN INABILITY TO PAY", () => {
  it("the KILL SWITCH blocks the charge and suspends NOTHING", async () => {
    // Tearing down every boosted campaign on the platform because somebody hit
    // the emergency stop is not a recoverable action. Refuse, count, retry.
    await fundCreator("u1", "PRO", MID_CYCLE);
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
    fp.seedCampaign({ id: "c1", userId: "u1" });
    fp.seedCampaign({ id: "c2", userId: "u1" });
    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c1", now: MID_CYCLE });
    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c2", now: MID_CYCLE });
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
    fp.seedCampaign({ id: "a", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-01-01") });
    fp.seedCampaign({ id: "b", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-02-01") });
    const first = await runBoostedCampaignCharges({ now: MID_CYCLE });
    // Sanity: PRO includes 1, so THIS sweep is what makes `b` sticky-paid.
    expect(first).toMatchObject({ included: 1, charged: 1 });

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
    expect(s).toMatchObject({ included: 0, charged: 1 });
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

  it("PRO (1 included, ceiling 3): un-boosting the FREE campaign never turns a PAID one free", async () => {
    // ⬅️ RE-POINTED at PRO. This used to run on MAX with a 3-campaign
    // inclusion; MAX is unlimited since 2026-08-31 and has no paid slot left
    // to bind. PRO is now the only tier where the question exists at all.
    await fundCreator("u1", "PRO", MID_CYCLE, 500);
    fp.seedCampaign({ id: "a", userId: "u1", boostedAt: new Date("2026-01-01") });
    fp.seedCampaign({ id: "b", userId: "u1", boostedAt: new Date("2026-01-02") });
    fp.seedCampaign({ id: "c", userId: "u1", boostedAt: new Date("2026-01-03") });

    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "a", now: MID_CYCLE });
    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "b", now: MID_CYCLE });
    const cResult = await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c", now: MID_CYCLE });
    expect(cResult).toMatchObject({ ok: true, chargedCredits: PRICE, withinInclusion: false });

    // Unboost `a` — the OLDEST, free campaign, not `c`.
    await unboostCampaign({ userId: "u1", campaignId: "a", now: MID_CYCLE });

    // `c` must NOT quietly become free: the vacated slot from `a` has NOT been
    // silently reassigned to it.
    const previewC = await previewCampaignBoost({ userId: "u1", plan: "PRO", campaignId: "c", now: MID_CYCLE });
    expect(previewC.boosted).toBe(true);

    // Roll into the next period: `c` is charged AGAIN (it is still a paid
    // slot), not folded into the inclusion.
    const user = fp.users.get("u1")!;
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: billingCycleKey(user, NEXT_ANCHOR) });
    const beforeSweep = await balanceOf("u1");
    const s = await runBoostedCampaignCharges({ now: NEXT_ANCHOR });
    // ⛳ BOTH b AND c STAY PAID, and the free slot `a` vacated goes to NOBODY.
    // Each of them BOUGHT its slot during this boost streak (owner: a paid
    // slot "doesnt transfer to another campaign"), so neither can slide into
    // the inclusion because a different campaign left.
    expect(s).toMatchObject({ included: 0, charged: 2 });
    expect(fulfilmentOf("c")).toBe("BOOSTED");
    expect(await balanceOf("u1")).toBe((beforeSweep ?? 0) - 2 * PRICE);
  });

  it("downgrading the SAME paid campaign and re-boosting it inside the period does NOT charge twice", async () => {
    // The brief's own worked test: downgrade a PAID campaign, re-boost the
    // SAME campaign in the same period → free (already paid for). This is
    // guaranteed by `boostedCampaignChargeKey`'s idempotency, independent of
    // the sticky-roster logic above — asserted here as its own scenario so a
    // future change to either mechanism cannot break it unnoticed.
    await fundCreator("u1", "PRO", MID_CYCLE);
    fp.seedCampaign({ id: "free1", userId: "u1" });
    fp.seedCampaign({ id: "paid1", userId: "u1" });
    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "free1", now: MID_CYCLE });
    const paidResult = await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "paid1", now: MID_CYCLE });
    expect(paidResult).toMatchObject({ chargedCredits: PRICE });
    const afterPaid = await balanceOf("u1");

    await unboostCampaign({ userId: "u1", campaignId: "paid1", now: MID_CYCLE });
    const reboost = await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "paid1", now: MID_CYCLE });

    // `chargedCredits` on a replay ECHOES the original amount (debit.ts's
    // duplicate-ack contract — see `boostedCampaignChargeKey`'s docblock) —
    // it is not a claim that NEW money moved. The balance and the ledger
    // entry count are the actual proof nothing was charged twice.
    expect(reboost).toMatchObject({ ok: true });
    expect(await balanceOf("u1")).toBe(afterPaid);
    expect(boostChargeEntries().filter((e) => e.refId === "paid1")).toHaveLength(1);
  });

  it("downgrading a PAID campaign then boosting a DIFFERENT campaign DOES charge", async () => {
    // The other half of the same worked test: downgrading `paid1` frees
    // nothing for a genuinely different, never-charged campaign — `paid1`'s
    // payment does not follow to `newcomer`.
    await fundCreator("u1", "PRO", MID_CYCLE, 500);
    fp.seedCampaign({ id: "free1", userId: "u1" });
    fp.seedCampaign({ id: "paid1", userId: "u1" });
    fp.seedCampaign({ id: "newcomer", userId: "u1" });
    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "free1", now: MID_CYCLE });
    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "paid1", now: MID_CYCLE });

    await unboostCampaign({ userId: "u1", campaignId: "paid1", now: MID_CYCLE });
    const result = await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "newcomer", now: MID_CYCLE });

    expect(result).toMatchObject({ ok: true, chargedCredits: PRICE, withinInclusion: false });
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
      entitledCount: 1,
      remainingIncluded: 1,
      chargeCredits: 0,
      shortfallCredits: 0,
    });
  });

  it("⛔ says the price AND that it RECURS once the inclusion is used", async () => {
    // The single fact most likely to be missed. If `recurringCredits` is ever
    // 0 here, the UI stops being able to say "and every month after".
    await fundCreator("u1", "PRO", MID_CYCLE);
    fp.seedCampaign({ id: "c1", userId: "u1" });
    fp.seedCampaign({ id: "c2", userId: "u1" });
    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c1", now: MID_CYCLE });

    const p = await previewCampaignBoost({
      userId: "u1",
      plan: "PRO",
      campaignId: "c2",
      now: MID_CYCLE,
    });

    expect(p.chargeCredits).toBe(PRICE);
    expect(p.recurringCredits).toBe(PRICE);
    expect(p.remainingIncluded).toBe(0);
    expect(p.activeCount).toBe(1);
    // The date the next charge falls due — the next anniversary, not +30 days.
    expect(p.nextChargeAt).toBe("2026-08-15T00:00:00.000Z");
    expect(p.cycleKey).toBe("2026-07-15");
  });

  it("reports the SHORTFALL so the UI can send them to a top-up", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE, 10);
    fp.seedCampaign({ id: "c1", userId: "u1" });
    fp.seedCampaign({ id: "c2", userId: "u1" });
    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c1", now: MID_CYCLE });

    const p = await previewCampaignBoost({
      userId: "u1",
      plan: "PRO",
      campaignId: "c2",
      now: MID_CYCLE,
    });

    expect(p.balanceCredits).toBe(10);
    expect(p.shortfallCredits).toBe(PRICE - 10);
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
    fp.seedCampaign({ id: "c1", userId: "u1", fulfilment: "BOOSTED", boostedAt: new Date("2026-06-01") });
    fp.seedCampaign({
      id: "c2",
      userId: "u1",
      fulfilment: "BOOSTED",
      boostedAt: new Date("2026-06-02"),
      masterCampaignId: "master1",
    });

    const s = await runBoostedCampaignCharges({ now: MID_CYCLE });

    expect(s).toMatchObject({ included: 1, charged: 1 });
  });
});

// MOVED TO THE NEW RULING 2026-09-06 (boosted-rail-05). This block was
// "boostCampaign — OAuth detach inside the charge transaction" and asserted
// that `oauth-ig` came out with `campaignId: null`. That detach was written
// 2026-08-15, when a boosted deal had ONE account set. The owner replaced that
// model on 2026-08-29 — *"there would be 2 sets of accounts for a ugc deal"* —
// and `refuseAdminControlledCampaignWrite` was rewritten to let a has-token
// account sit on a boosted campaign. Boosting silently stripping them was the
// leftover, and it broke live normal-rail posts whose PostTarget still pointed
// at the account. Both sets coexist; the transition touches neither.
describe("boostCampaign — a fulfilment flip does NOT move accounts (owner 2026-08-29)", () => {
  it("leaves BOTH account sets on the campaign when NORMAL → BOOSTED", async () => {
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
    expect(fp.connectedAccounts.find((a) => a.id === "oauth-ig")?.campaignId).toBe("c1");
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

  // MOVED TO THE NEW RULING 2026-09-06 (boosted-rail-02). This was "does not
  // strip admin-attached partner handles on un-boost" and expected `partner-tt`
  // to keep `campaignId`. That pinned the BUG, not the rule: the route docblock
  // (owner 2026-08-15) says "BOOSTED → NORMAL detaches token-less partner rows
  // only", and the detach was a no-op because it ran BEFORE the flip and was
  // handed the locked BOOSTED snapshot. The consequence of leaving the row
  // attached is the one the docblock names — it looks linked and silently
  // produces nothing — plus the creator can then re-point or delete a handle
  // the partner sources. The creator's OWN account still stays put.
  it("detaches the token-less partner handle on un-boost, and only that", async () => {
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
    expect(fp.connectedAccounts.find((a) => a.id === "partner-tt")?.campaignId).toBeNull();
  });

  it("two concurrent un-boosts leave the creator's own account alone", async () => {
    // Sol 5b736686, RE-AIMED 2026-09-06 (boosted-rail-02). The original claim
    // was that neither un-boost may touch the partner handle at all; that was
    // the no-op detach being mistaken for the rule. The partner handle SHOULD
    // come off — the deal really did leave BOOSTED — and what must survive an
    // interleaving is (a) the creator's own has-token account, and (b) the
    // absence of a SECOND detach on a campaign nobody flipped, which is now
    // fenced by the `alreadyNormal` early return one case above rather than by
    // the helper's guard. Reproduce the interleaving: after the first BOOSTED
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
    expect(fp.connectedAccounts.find((a) => a.id === "partner-tt")?.campaignId).toBeNull();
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

/**
 * ⛳ boosted-rail-06 (2026-09-06) — WHAT MAKES A CAMPAIGN "ALREADY PAID FOR".
 *
 * `stickyPaidCampaignIds` used to ask only whether a ledger row EXISTED at
 * (BOOSTED_CAMPAIGN, campaignId) inside the current streak. A REFUND is a row.
 * So an operator who refunded a disputed 30-credit boost pinned that campaign
 * as paid FOREVER: it stopped competing for a plan-included slot, and the next
 * cycle's sweep debited it 30 again — on MAX, with three included deals and
 * three live, the creator was still billed 60/month for two of them.
 *
 * Paid-ness is now the NET debit for the streak.
 */
describe("stickyPaidCampaignIds — paid means NET debits, not 'a row exists'", () => {
  const boostedAt = new Date("2026-09-01T00:00:00Z");
  const campaign = {
    id: "c2",
    name: "c2",
    userId: "u1",
    fulfilment: "BOOSTED",
    boostedAt,
    archivedAt: null,
    masterCampaignId: null,
    partnerCallBookedAt: null,
  } as unknown as Parameters<typeof stickyPaidCampaignIds>[2][number];

  const txWith = (entries: Array<{ createdAt: Date; amountCredits: number }>) =>
    ({
      creditLedgerEntry: { findMany: async () => entries },
    }) as unknown as Parameters<typeof stickyPaidCampaignIds>[0];

  it("⛔ a DEBIT refunded IN FULL leaves the campaign competing for the inclusion", async () => {
    const sticky = await stickyPaidCampaignIds(
      txWith([
        { createdAt: new Date("2026-09-01T10:00:00Z"), amountCredits: -30 },
        { createdAt: new Date("2026-09-02T10:00:00Z"), amountCredits: 30 },
      ]),
      "u1",
      [campaign],
    );
    expect(sticky.has("c2")).toBe(false);
  });

  it("an UNREFUNDED debit is still sticky — the fix is not a blanket off-switch", async () => {
    const sticky = await stickyPaidCampaignIds(
      txWith([{ createdAt: new Date("2026-09-01T10:00:00Z"), amountCredits: -30 }]),
      "u1",
      [campaign],
    );
    expect(sticky.has("c2")).toBe(true);
  });

  it("a PARTIAL refund is still sticky — they are out of pocket for the streak", async () => {
    const sticky = await stickyPaidCampaignIds(
      txWith([
        { createdAt: new Date("2026-09-01T10:00:00Z"), amountCredits: -30 },
        { createdAt: new Date("2026-09-02T10:00:00Z"), amountCredits: 15 },
      ]),
      "u1",
      [campaign],
    );
    expect(sticky.has("c2")).toBe(true);
  });

  it("a refund from a PRIOR streak cannot cancel this streak's charge", async () => {
    // Both bounds still apply: entries before `boostedAt` are ignored
    // entirely, so an old refund cannot net away a fresh debit.
    const sticky = await stickyPaidCampaignIds(
      txWith([
        { createdAt: new Date("2026-08-01T10:00:00Z"), amountCredits: 30 },
        { createdAt: new Date("2026-09-01T10:00:00Z"), amountCredits: -30 },
      ]),
      "u1",
      [campaign],
    );
    expect(sticky.has("c2")).toBe(true);
  });
});

describe("confirmed boost price", () => {
  it("refuses a stale included quote before any debit, then accepts the reviewed 30-credit quote once", async () => {
    await fundCreator("quoted", "PRO", MID_CYCLE, 100);
    fp.seedCampaign({ id: "first-quoted", userId: "quoted", fulfilment: "BOOSTED", boostedAt: MID_CYCLE });
    fp.seedCampaign({ id: "extra-quoted", userId: "quoted" });
    const input = { userId: "quoted", plan: "PRO" as const, campaignId: "extra-quoted", now: MID_CYCLE };
    expect(await boostCampaign({ ...input, maxChargeCredits: 0 })).toMatchObject({ ok: false, reason: "PRICE_CHANGED" });
    expect(await balanceOf("quoted")).toBe(100);
    expect(fulfilmentOf("extra-quoted")).toBe("NORMAL");
    expect(await boostCampaign({ ...input, maxChargeCredits: PRICE })).toMatchObject({ ok: true, chargedCredits: PRICE });
    expect(await boostCampaign({ ...input, maxChargeCredits: PRICE })).toMatchObject({ ok: true, alreadyBoosted: true, chargedCredits: 0 });
    expect(await balanceOf("quoted")).toBe(100 - PRICE);
    expect(boostChargeEntries()).toHaveLength(1);
  });
  it("quotes a new unpersisted deal without creating it", async () => {
    await fundCreator("uncreated", "PRO", MID_CYCLE, 100);
    expect(await previewCampaignBoost({ userId: "uncreated", plan: "PRO", now: MID_CYCLE })).toMatchObject({ available: true, chargeCredits: 0, blockedReason: null });
    expect(fp.campaigns.size).toBe(0);
    expect(boostChargeEntries()).toHaveLength(0);
  });
});

it("rechecks the active trial cap at the injected purchase time", async () => {
  fp.seedUser({ id: "trial-fresh", plan: "MAX", createdAt: ANCHOR_15, trialEndsAt: new Date("2026-07-21T00:00:00Z"), stripeSubscriptionId: null });
  fp.seedCampaign({ id: "trial-used", userId: "trial-fresh", fulfilment: "BOOSTED", boostedAt: MID_CYCLE });
  fp.seedCampaign({ id: "trial-extra", userId: "trial-fresh" });
  expect(await boostCampaign({ userId: "trial-fresh", plan: "MAX", campaignId: "trial-extra", now: MID_CYCLE, creditMetered: true, maxChargeCredits: 30 })).toMatchObject({ ok: false, reason: "TRIAL_BOOST_CAP" });
  expect(boostChargeEntries()).toHaveLength(0);
});


describe("first paid period's upfront activation grant", () => {
  it("bills the containing period once even though activation used the next key", async () => {
    vi.useFakeTimers(); vi.setSystemTime(MID_CYCLE);
    try {
      fp.seedUser({ id: "activation-user", plan: "PRO", createdAt: ANCHOR_15 });
      fp.seedCampaign({ id: "activation-included", userId: "activation-user", fulfilment: "BOOSTED", boostedAt: new Date("2026-07-19") });
      fp.seedCampaign({ id: "activation-paid", userId: "activation-user", fulfilment: "BOOSTED", boostedAt: new Date("2026-07-20") });
      const activation = await grantCreditsOnPlanActivation("activation-user", MID_CYCLE);
      expect(activation).toMatchObject({ cycleKey: "2026-08-15", creditedNow: MONTHLY_CREDIT_ALLOTMENT.PRO });
      expect(await runBoostedCampaignCharges({ now: MID_CYCLE })).toMatchObject({ charged: 1, deferred: 0 });
      expect(await runBoostedCampaignCharges({ now: SAME_PERIOD_NEXT_MONTH })).toMatchObject({ charged: 0, deferred: 0 });
      expect(boostChargeEntries()).toHaveLength(1);
      expect(boostChargeEntries()[0].cycleKey).toBe("2026-07-15");
    } finally { vi.useRealTimers(); }
  });

  it.each([
    ["2026-09-15", "2026-07-20T00:00:00Z"],
    ["2026-08-15", "2026-07-14T23:59:59Z"],
    ["2026-08-15", "2026-07-21T00:00:00Z"],
  ])("does not treat unrelated grant %s created %s as this period's funding", async (cycleKey, createdAt) => {
    vi.useFakeTimers(); vi.setSystemTime(new Date(createdAt));
    try {
      fp.seedUser({ id: "unrelated-user", plan: "PRO", createdAt: ANCHOR_15 });
      fp.seedCampaign({ id: "unrelated-included", userId: "unrelated-user", fulfilment: "BOOSTED", boostedAt: new Date("2026-07-19") });
      fp.seedCampaign({ id: "unrelated-paid", userId: "unrelated-user", fulfilment: "BOOSTED", boostedAt: new Date("2026-07-20") });
      await grantCycleCredits({ userId: "unrelated-user", plan: "PRO", cycleKey });
      expect(await runBoostedCampaignCharges({ now: MID_CYCLE })).toMatchObject({ charged: 0, deferred: 1, suspended: 0 });
      expect(boostChargeEntries()).toHaveLength(0);
    } finally { vi.useRealTimers(); }
  });
});
