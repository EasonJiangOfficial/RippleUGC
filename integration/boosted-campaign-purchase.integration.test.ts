import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";
const fault = vi.hoisted(() => ({ campaignUpdate: false }));
vi.mock("@/lib/prisma", async () => {
  const db = (await import("./db")).makeTestPrisma();
  return { prisma: new Proxy(db, { get(target, key) {
    if (key === "$transaction") return (fn: (tx: unknown) => unknown, options: unknown) => target.$transaction(async tx => fn(new Proxy(tx, { get(t, k) {
      if (k === "campaign" && fault.campaignUpdate) return new Proxy(t.campaign, { get(delegate, op) { if (op === "update") return async () => { throw new Error("injected campaign update failure"); }; return Reflect.get(delegate, op); } });
      return Reflect.get(t, k);
    } })), options as never);
    const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
  } }) };
});
vi.mock("@/lib/alerts/record", () => ({ recordAlert: async () => {} }));
vi.mock("@/lib/notification-service", () => ({ createNotification: async () => ({ ok: true }) }));
vi.mock("@/lib/site-settings", () => ({ getPartnerCallBookingUrl: async () => null }));
import { prisma as workerDb } from "@/lib/prisma";
import { boostCampaign, previewCampaignBoost } from "@/lib/plan/boosted-campaign-billing";
import { assertCreditInvariant } from "@/lib/credits/ledger";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { billingCycleKey } from "@/lib/credits/billing-cycle";
const db = makeTestPrisma();
const NOW = new Date("2026-09-07T10:00:00Z");
const prefix = `boost-purchase-${process.pid}-${Date.now()}`;
const users: string[] = [];
async function fixture(includedUsed = true, credits = 90) {
  const id = `${prefix}-${users.length}`; users.push(id);
  const user = await db.user.create({ data: { id, email: `${id}@ripple.test`, role: "CREATOR", plan: "PRO", createdAt: NOW, stripeSubscriptionId: `sub_${id}` } });
  await grantCycleCredits({ userId: id, plan: "PRO", cycleKey: billingCycleKey(user, NOW), credits });
  if (includedUsed) await db.campaign.create({ data: { userId: id, name: "Included", fulfilment: "BOOSTED", boostedAt: NOW } });
  const campaign = await db.campaign.create({ data: { userId: id, name: "Draft setup" } });
  return { userId: id, campaignId: campaign.id, plan: "PRO" as const, now: NOW };
}
async function reconcile(userId: string, expected: number) {
  const account = await db.creditAccount.findUniqueOrThrow({ where: { userId } });
  await assertCreditInvariant(account.id);
  const entries = await db.creditLedgerEntry.findMany({ where: { userId } });
  expect(Number(account.balanceCredits)).toBe(expected);
  expect(entries.reduce((sum, e) => sum + Number(e.amountCredits), 0)).toBe(expected);
  expect(Number(account.lifetimeSpentCredits)).toBe(entries.filter(e => Number(e.amountCredits) < 0).reduce((n, e) => n - Number(e.amountCredits), 0));
}
beforeEach(() => { fault.campaignUpdate = false; });
afterAll(async () => {
  const ids = (await db.creditAccount.findMany({ where: { userId: { in: users } }, select: { id: true } })).map(a => a.id);
  await db.creditLedgerEntry.deleteMany({ where: { creditAccountId: { in: ids } } });
  await db.creditCycleEvent.deleteMany({ where: { creditAccountId: { in: ids } } });
  await db.creditAccount.deleteMany({ where: { id: { in: ids } } });
  await db.user.deleteMany({ where: { id: { in: users } } });
  await db.$disconnect(); await workerDb.$disconnect();
});
describe("boost purchase and ledger atomicity", () => {
  it("does not debit a draft or quote; eight concurrent finishes debit exactly30 once", async () => {
    const input = await fixture();
    expect(await previewCampaignBoost(input)).toMatchObject({ chargeCredits: 30 });
    await reconcile(input.userId, 90);
    const results = await Promise.all(Array.from({ length: 8 }, () => boostCampaign({ ...input, maxChargeCredits: 30 })));
    expect(results.filter(r => r.ok && r.chargedCredits === 30)).toHaveLength(1);
    expect(results.every(r => r.ok)).toBe(true);
    expect(await db.creditLedgerEntry.count({ where: { userId: input.userId, refType: "BOOSTED_CAMPAIGN" } })).toBe(1);
    await reconcile(input.userId, 60);
  });
  it("rollback after debit preserves normal setup and balance; retry charges once", async () => {
    const input = await fixture(); fault.campaignUpdate = true;
    await expect(boostCampaign({ ...input, maxChargeCredits: 30 })).rejects.toThrow("injected campaign update failure");
    await reconcile(input.userId, 90);
    expect((await db.campaign.findUniqueOrThrow({ where: { id: input.campaignId } })).fulfilment).toBe("NORMAL");
    fault.campaignUpdate = false;
    expect(await boostCampaign({ ...input, maxChargeCredits: 30 })).toMatchObject({ ok: true, chargedCredits: 30 });
    await reconcile(input.userId, 60);
  });
  it("two included quotes racing for one slot never charge the losing setup", async () => {
    const input = await fixture(false);
    const other = await db.campaign.create({ data: { userId: input.userId, name: "Second draft" } });
    const results = await Promise.all([input.campaignId, other.id].map(campaignId => boostCampaign({ ...input, campaignId, maxChargeCredits: 0 })));
    expect(results.filter(r => r.ok)).toHaveLength(1);
    expect(results.filter(r => !r.ok && r.reason === "PRICE_CHANGED")).toHaveLength(1);
    await reconcile(input.userId, 90);
  });
  it("short balance, stale owner and newly downgraded plan cannot debit", async () => {
    const input = await fixture(true, 10);
    expect(await boostCampaign({ ...input, maxChargeCredits: 30 })).toMatchObject({ ok: false, reason: "INSUFFICIENT_CREDITS" });
    expect(await boostCampaign({ ...input, userId: "not-owner", maxChargeCredits: 30 })).toMatchObject({ ok: false, reason: "NOT_FOUND" });
    await db.user.update({ where: { id: input.userId }, data: { plan: "LITE" } });
    expect(await boostCampaign({ ...input, maxChargeCredits: 30 })).toMatchObject({ ok: false, reason: "PLAN_NOT_ELIGIBLE" });
    await reconcile(input.userId, 10);
  });
});
