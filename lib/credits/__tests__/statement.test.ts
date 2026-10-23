/**
 * `listCreditStatement` (lib/credits/statement.ts) — the ONE reader behind both
 * the creator's statement and the admin's ledger view.
 *
 * The property that matters most is not formatting, it is SCOPE: the query
 * filters on `CreditLedgerEntry.userId`, the server-derived column, so one
 * user's statement can never contain another's rows. That is asserted here at
 * the lib layer and again at the route layer, because a leak of somebody's
 * spending history is the worst thing this surface can do.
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
  CREDIT_STATEMENT_MAX_TAKE,
  describeCreditEntry,
  listCreditStatement,
} from "@/lib/credits/statement";
import { getOrCreateCreditAccount } from "@/lib/credits/account";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { debitCredits } from "@/lib/credits/debit";
import { postManualCreditAdjustment } from "@/lib/credits/adjust";

beforeEach(() => {
  fp.reset();
});

async function fund(userId: string, credits: number, cycleKey = "2026-07") {
  // Seeded so `postManualCreditAdjustment` can resolve holdability from the
  // user's own columns (it no longer takes a caller-supplied plan).
  fp.seedUser({ id: userId, plan: "PRO" });
  await getOrCreateCreditAccount(userId);
  await grantCycleCredits({ userId, plan: "PRO", cycleKey, credits });
}

describe("⚠️ SCOPE — a statement contains only the acting user's rows", () => {
  it("never returns another user's entries", async () => {
    await fund("mine", 90);
    await fund("theirs", 90);
    await debitCredits({
      userId: "theirs",
      plan: "PRO",
      action: "EDIT",
      idempotencyKey: "theirs-edit-1",
      refType: "EDIT_JOB",
      refId: "job_theirs",
    });

    const mine = await listCreditStatement({ userId: "mine" });
    const theirs = await listCreditStatement({ userId: "theirs" });

    // Both users have history, so this is not vacuous.
    expect(mine.entries.length).toBeGreaterThan(0);
    expect(theirs.entries.length).toBeGreaterThan(mine.entries.length);
    // And no row of mine belongs to them.
    expect(theirs.entries.some((e) => e.label === "Video edit")).toBe(true);
    expect(mine.entries.some((e) => e.label === "Video edit")).toBe(false);
  });

  it("an unknown user gets an empty statement, not everyone's", async () => {
    await fund("mine", 90);
    const none = await listCreditStatement({ userId: "nobody" });
    expect(none.entries).toEqual([]);
    expect(none.hasMore).toBe(false);
  });
});

describe("what the statement says", () => {
  it("returns newest first, with the running balance on each row", async () => {
    await fund("u1", 90);
    await debitCredits({
      userId: "u1",
      plan: "PRO",
      action: "EDIT",
      idempotencyKey: "u1-edit-1",
      refType: "EDIT_JOB",
      refId: "job_1",
    });

    const { entries } = await listCreditStatement({ userId: "u1" });

    expect(entries).toHaveLength(2);
    // Newest first: the edit, then the grant that funded it.
    expect(entries[0].label).toBe("Video edit");
    expect(entries[0].amountCredits).toBe(-4);
    expect(entries[0].balanceAfterCredits).toBe(86);
    expect(entries[1].label).toBe("Monthly plan credits");
    expect(entries[1].amountCredits).toBe(90);
  });

  it("carries an adjustment's REASON, so a manual correction is never unexplained", async () => {
    await fund("u1", 90);
    await postManualCreditAdjustment({
      userId: "u1",
      amountCredits: 8,
      reason: "Apology for the failed boost renewal",
      adminUserId: "admin_1",
      clientRef: "stmt-ref-1",
    });

    const { entries } = await listCreditStatement({ userId: "u1" });
    expect(entries[0].type).toBe("ADJUSTMENT");
    expect(entries[0].label).toBe("Adjustment by Ripple");
    expect(entries[0].memo).toBe("Apology for the failed boost renewal");
    expect(entries[0].manual).toBe(true);
  });

  it("serialises amounts as plain numbers, never as a Prisma.Decimal object", async () => {
    await fund("u1", 90);
    const { entries } = await listCreditStatement({ userId: "u1" });
    // A Decimal would serialise to {"s":..,"e":..,"d":[..]} on a creator's
    // statement, which is how this class of bug reaches production.
    expect(typeof entries[0].amountCredits).toBe("number");
    expect(typeof entries[0].balanceAfterCredits).toBe("number");
    expect(JSON.stringify(entries[0])).toContain('"amountCredits":90');
  });
});

describe("paging", () => {
  it("clamps take, and reports hasMore without a second query", async () => {
    await fund("u1", 90);
    for (let i = 0; i < 5; i += 1) {
      await debitCredits({
        userId: "u1",
        plan: "PRO",
        action: "EDIT",
        idempotencyKey: `u1-edit-${i}`,
        refType: "EDIT_JOB",
        refId: `job_${i}`,
      });
    }

    const page = await listCreditStatement({ userId: "u1", take: 2 });
    expect(page.entries).toHaveLength(2);
    expect(page.hasMore).toBe(true);

    const all = await listCreditStatement({ userId: "u1", take: 100 });
    expect(all.entries).toHaveLength(6);
    expect(all.hasMore).toBe(false);

    // A client asking for the whole table gets the ceiling, not the table.
    const clamped = await listCreditStatement({
      userId: "u1",
      take: CREDIT_STATEMENT_MAX_TAKE + 10_000,
    });
    expect(clamped.entries.length).toBeLessThanOrEqual(CREDIT_STATEMENT_MAX_TAKE);
  });
});

describe("describeCreditEntry stays TOTAL over an open action set", () => {
  it("labels every current type and action", () => {
    expect(describeCreditEntry({ type: "GRANT", action: null, unitCount: null })).toBe(
      "Monthly plan credits",
    );
    expect(describeCreditEntry({ type: "TOPUP", action: null, unitCount: null })).toBe(
      "Credits purchased",
    );
    expect(describeCreditEntry({ type: "REFUND", action: null, unitCount: null })).toBe(
      "Refund",
    );
    expect(describeCreditEntry({ type: "EXPIRY", action: null, unitCount: null })).toBe(
      "Credits expired",
    );
    expect(
      describeCreditEntry({ type: "ADJUSTMENT", action: null, unitCount: null }),
    ).toBe("Adjustment by Ripple");
    expect(describeCreditEntry({ type: "DEBIT", action: "EDIT", unitCount: 1 })).toBe(
      "Video edit",
    );
    // SPEC CHANGE (review UI-5, 2026-10-22; owner 2026-10-21: "boosted posting
    // no longer exists"): the retired purposes keep their rows as history and
    // read the way the admin ledger reads them, with no Boosted copy.
    expect(
      describeCreditEntry({ type: "DEBIT", action: "PREMIUM_POST", unitCount: 3 }),
    ).toBe("Posting to 3 platforms (ended)");
    expect(
      describeCreditEntry({ type: "DEBIT", action: "PREMIUM_POST", unitCount: 1 }),
    ).toBe("Posting (ended)");
    expect(
      describeCreditEntry({ type: "DEBIT", action: "BOOSTED_CAMPAIGN", unitCount: 1 }),
    ).toBe("Deal setup (ended)");
  });

  it("⚠️ falls back rather than crashing on an action the rate table adds later", () => {
    // BILLABLE_ACTIONS is deliberately an open set — a new action is priceable
    // by editing the rate table with NO migration. An unlabelled one must read
    // as "Charge", never as a blank cell and never as a throw.
    expect(
      describeCreditEntry({ type: "DEBIT", action: "SOMETHING_NEW", unitCount: 1 }),
    ).toBe("Charge");
  });
});
