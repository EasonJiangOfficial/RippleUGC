/**
 * A FULL admin (`adminRole === "ADMIN"`) is never debited (2026-10-12).
 *
 * They resolve to MAX for features (`loadEffectivePlan`, `effectiveCreatorPlan`),
 * so the plan check in `debitCreditsInTx` lets them through. Check (0a) is the
 * one choke point that waives the charge for every caller: `ok: true`,
 * `metered: false`, no ledger row, balance untouched. Refunds then find no debit
 * and no-op. `quoteCredits` and `isCreditMeteredUser` must agree with it, or a
 * pre-check blocks an admin the debit would have let through.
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
import { refundCredits } from "@/lib/credits/refund";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { getOrCreateCreditAccount } from "@/lib/credits/account";
import { isCreditMeteredUser } from "@/lib/credits/plans";
import { resolveCreditHoldability } from "@/lib/credits/adjust";
import { CURRENT_BILLABLE_ACTIONS, priceCredits } from "@/lib/credits/rates";

beforeEach(() => {
  fp.reset();
  fp.users.clear();
});

async function fund(userId: string, credits: number) {
  await getOrCreateCreditAccount(userId);
  await grantCycleCredits({ userId, plan: "MAX", cycleKey: "2026-10", credits });
}

const debits = () => [...fp.ledgerEntries.values()].filter((e) => e.type === "DEBIT");

function debit(userId: string, action: (typeof CURRENT_BILLABLE_ACTIONS)[number], key = "k1") {
  return debitCredits({
    userId,
    plan: "MAX",
    action,
    unitCount: 1,
    refType: "SCHEDULED_POST_GROUP",
    refId: "ref_1",
    idempotencyKey: key,
  });
}

describe("debitCredits — a full admin on MAX is never charged", () => {
  // EDIT only since 2026-10-21: every other action now THROWS before the admin
  // exemption (CreditActionRetiredError, debit.test.ts).
  it.each(["EDIT"] as const)("%s: ok, metered:false, no ledger row, balance untouched", async (action) => {
    fp.seedUser({ id: "admin", plan: "MAX", adminRole: "ADMIN" });
    await fund("admin", 50);

    const res = await debit("admin", action);

    expect(res).toMatchObject({ ok: true, metered: false, chargedCredits: 0 });
    expect(debits()).toHaveLength(0);
    const account = await fp.client.creditAccount.findUnique({ where: { userId: "admin" } });
    expect(account!.balanceCredits.toNumber()).toBe(50);
  });

  it("at a ZERO balance: ok, no ledger row, balance still 0 (never refused)", async () => {
    fp.seedUser({ id: "admin", plan: "MAX", adminRole: "ADMIN" });
    await getOrCreateCreditAccount("admin");

    const res = await debit("admin", "EDIT");

    expect(res).toMatchObject({ ok: true, metered: false });
    expect(debits()).toHaveLength(0);
    const account = await fp.client.creditAccount.findUnique({ where: { userId: "admin" } });
    expect(account!.balanceCredits.toNumber()).toBe(0);
  });

  it("with NO credit account: ok, and no account is materialised", async () => {
    fp.seedUser({ id: "admin", plan: "MAX", adminRole: "ADMIN" });

    const res = await debit("admin", "EDIT");

    expect(res).toMatchObject({ ok: true, metered: false });
    expect(await fp.client.creditAccount.findUnique({ where: { userId: "admin" } })).toBeNull();
  });

  it("PROVES THE ABOVE IS NOT VACUOUS: the same MAX row with adminRole USER IS charged", async () => {
    fp.seedUser({ id: "creator", plan: "MAX", adminRole: "USER" });
    await fund("creator", 50);

    const res = await debit("creator", "EDIT");

    expect(res).toMatchObject({ ok: true, metered: true, chargedCredits: priceCredits("EDIT") });
    expect(debits()).toHaveLength(1);
  });

  it.each([
    ["a SCOPED admin (adminRole USER + capabilities)", { adminRole: "USER", adminCapabilities: ["BOOSTED_CAMPAIGNS"] }],
    ["a REVIEWER", { adminRole: "REVIEWER" }],
  ])("%s IS charged like any MAX creator", async (_label, role) => {
    fp.seedUser({ id: "staff", plan: "MAX", ...role });
    await fund("staff", 50);

    const res = await debit("staff", "EDIT");

    expect(res).toMatchObject({ ok: true, metered: true, chargedCredits: priceCredits("EDIT") });
    expect(debits()).toHaveLength(1);
  });

  it("a scoped admin at ZERO balance is REFUSED, exactly like a creator", async () => {
    fp.seedUser({ id: "staff", plan: "MAX", adminRole: "USER", adminCapabilities: ["BOOSTED_CAMPAIGNS"] });
    await getOrCreateCreditAccount("staff");

    const res = await debit("staff", "EDIT");

    expect(res).toMatchObject({ ok: false, reason: "INSUFFICIENT_CREDITS" });
  });

  it("refund after an admin debit is a no-op: nothing to refund, balance unchanged", async () => {
    fp.seedUser({ id: "admin", plan: "MAX", adminRole: "ADMIN" });
    await fund("admin", 50);
    await debit("admin", "EDIT");

    const refund = await refundCredits({
      userId: "admin",
      refType: "SCHEDULED_POST_GROUP",
      refId: "ref_1",
      idempotencyKey: "k1:refund",
    });

    expect(refund.ok).toBe(false);
    expect([...fp.ledgerEntries.values()].filter((e) => e.type === "REFUND")).toHaveLength(0);
    const account = await fp.client.creditAccount.findUnique({ where: { userId: "admin" } });
    expect(account!.balanceCredits.toNumber()).toBe(50);
  });

  it("an EXPLICIT refund amount cannot mint the never-taken credits either", async () => {
    fp.seedUser({ id: "admin", plan: "MAX", adminRole: "ADMIN" });
    await getOrCreateCreditAccount("admin");
    await debit("admin", "EDIT");

    const refund = await refundCredits({
      userId: "admin",
      refType: "SCHEDULED_POST_GROUP",
      refId: "ref_1",
      idempotencyKey: "k1:refund-explicit",
      credits: priceCredits("EDIT"),
    });

    expect(refund).toMatchObject({ ok: false, reason: "NOTHING_TO_REFUND" });
    const account = await fp.client.creditAccount.findUnique({ where: { userId: "admin" } });
    expect(account!.balanceCredits.toNumber()).toBe(0);
  });
});

describe("quoteCredits — an admin's cost is covered", () => {
  it("flags unlimited, affordable, no shortfall, with the real price", async () => {
    fp.seedUser({ id: "admin", plan: "MAX", adminRole: "ADMIN" });

    const quote = await quoteCredits("admin", "MAX", "EDIT");

    expect(quote).toEqual({
      metered: false,
      unlimited: true,
      requiredCredits: priceCredits("EDIT"),
      balanceCredits: 0,
      affordable: true,
      shortfallCredits: 0,
    });
  });

  it("a non-admin MAX with no balance is NOT affordable (not vacuous)", async () => {
    fp.seedUser({ id: "creator", plan: "MAX", adminRole: "USER" });
    const quote = await quoteCredits("creator", "MAX", "EDIT");
    expect(quote).toMatchObject({ metered: true, affordable: false });
    expect("unlimited" in quote).toBe(false);
  });
});

describe("the pre-check predicate agrees with the debit", () => {
  it("isCreditMeteredUser is false for a full admin on MAX, true for a creator", () => {
    const base = { plan: "MAX" as const, stripeSubscriptionId: null, trialEndsAt: null };
    expect(isCreditMeteredUser({ ...base, adminRole: "ADMIN" })).toBe(false);
    expect(isCreditMeteredUser({ ...base, adminRole: "USER" })).toBe(true);
    expect(isCreditMeteredUser(base)).toBe(true);
  });

  it("a full admin can still HOLD credits, so a bought pack is credited, not stranded", async () => {
    fp.seedUser({ id: "admin", plan: "MAX", adminRole: "ADMIN" });
    expect(await resolveCreditHoldability("admin")).toEqual({ canHold: true, plan: "MAX" });
  });
});
