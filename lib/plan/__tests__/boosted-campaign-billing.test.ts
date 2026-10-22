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







  // INVERTED 2026-08-26 (owner: *"you should be able to choose normal vs
  // boosted how else would it become boosted"*). The WRITE side moved with the
  // COUNTING side, which is the only safe way to move either.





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




// ⛳⛳ OWNER, 2026-10-19 (to a creator asking if a lapsed Pro loses the boosted
// deal): "naw it'll just be there but u cant post more vids unless u switch it
// back to normal campaign". The sweep NEVER switches a deal to NORMAL any more:
// a short balance marks a PAID deal unpaid, a lapsed plan leaves every deal
// uncovered, and both stay BOOSTED with their accounts, posts and history.
// Coverage is read through the same function every door uses.
const coveredIds = async (userId: string, now: Date) =>
  [...((await loadBoostedCoverageForUser(userId, now))?.covered ?? [])].sort();



describe("un-boosting", () => {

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


  it("un-boosting an already-NORMAL campaign is a no-op, not an error", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE);
    fp.seedCampaign({ id: "c1", userId: "u1" });

    const res = await unboostCampaign({ userId: "u1", campaignId: "c1", now: MID_CYCLE });

    expect(res).toMatchObject({ ok: true, alreadyNormal: true });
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


});

describe("the sweep is BOUNDED and ISOLATES failures", () => {


  it("a creator with no boosted campaigns is not even a candidate", async () => {
    await fundCreator("u1", "PRO", MID_CYCLE);
    fp.seedCampaign({ id: "c1", userId: "u1" });

    const s = await runBoostedCampaignCharges({ now: MID_CYCLE });

    expect(s.scanned).toBe(0);
    expect(s.charged).toBe(0);
  });


  // ⛔ THE REVENUE ASSERTION, INVERTED 2026-08-26. This used to prove a joined
  // replica was neither counted nor charged. Now that a joined UGC Deal can be
  // boosted, "not counted" would mean a free partner-run campaign the owner
  // pays for and never bills, so the sweep must see BOTH: one included, one
  // charged.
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
  it("quotes a new unpersisted deal without creating it", async () => {
    await fundCreator("uncreated", "PRO", MID_CYCLE, 100);
    expect(await previewCampaignBoost({ userId: "uncreated", plan: "PRO", now: MID_CYCLE })).toMatchObject({ available: true, chargeCredits: 0, blockedReason: null });
    expect(fp.campaigns.size).toBe(0);
    expect(boostChargeEntries()).toHaveLength(0);
  });
});



