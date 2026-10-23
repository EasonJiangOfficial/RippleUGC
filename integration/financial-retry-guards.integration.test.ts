import { beforeAll, afterAll, describe, it, expect, vi } from "vitest";
vi.mock("@/lib/prisma", async () => {
  const { makeTestPrisma } = await import("./db");
  return { prisma: makeTestPrisma() };
});
import { prisma } from "@/lib/prisma";
vi.mock("@/lib/notification-service", () => ({ createNotification: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(), resolveAlert: vi.fn() }));
import { grantCreditsOnPlanActivation } from "@/lib/credits/activation";
import { runBoostedCampaignCharges } from "@/lib/plan/boosted-campaign-billing";
import { billingCycleKey, nextBillingCycleKey, billingPeriodStart } from "@/lib/credits/billing-cycle";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { refundCredits } from "@/lib/credits/refund";
import { recordScheduledPostsCreated, scheduledPostChargeKey, reconcilePremiumPostCharge } from "@/lib/scheduling/hooks";
import { HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";
import type { PrismaTx } from "@/lib/credits/tx";
const uid = `financial-retry-${process.pid}-${Date.now()}`;
const postId = `${uid}-post`;
const users = [uid];
function charge(tx: PrismaTx, id = postId) {
  return recordScheduledPostsCreated({ origin: "CREATOR_API", userId: uid, campaignId: `${uid}-campaign`, hasVideo: true, hasTargets: true, willPublish: true, premiumRail: true, campaignBoosted: true, targetCount: 4, plan: "PRO", tx }, [id]);
}
beforeAll(async () => {
  for (const name of HANDOFF_SHEET_ENV_VARS) vi.stubEnv(name, `test-${name}`);
  await prisma.user.create({ data: { id: uid, email: `${uid}@ripple.test`, plan: "PRO", isCreatorEnabled: true } });
  await grantCycleCredits({ userId: uid, plan: "PRO", cycleKey: "2026-09-07" });
});
afterAll(async () => {
  await prisma.creditLedgerEntry.deleteMany({ where: { userId: { in: users } } });
  await prisma.creditCycleEvent.deleteMany({ where: { userId: { in: users } } });
  await prisma.creditAccount.deleteMany({ where: { userId: { in: users } } });
  await prisma.campaign.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect(); vi.unstubAllEnvs();
});
describe("actual create hook and Postgres account locking", () => {
  it("concurrent deliveries charge once before and once after a full refund", async () => {
    const before = (await prisma.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).balanceCredits.toNumber();
    await Promise.all(Array.from({ length: 6 }, () => prisma.$transaction(tx => charge(tx), { timeout: 15000 })));
    expect(await prisma.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT", refId: postId } })).toBe(1);
    expect(await refundCredits({ userId: uid, refType: "SCHEDULED_POST", refId: postId, idempotencyKey: `${uid}-refund` })).toMatchObject({ ok: true, refundedCredits: 2 });
    await Promise.all(Array.from({ length: 6 }, () => prisma.$transaction(tx => charge(tx), { timeout: 15000 })));
    const debits = await prisma.creditLedgerEntry.findMany({ where: { userId: uid, type: "DEBIT", refId: postId }, orderBy: { createdAt: "asc" } });
    expect(debits.map(e => e.idempotencyKey)).toEqual([scheduledPostChargeKey(postId), `${scheduledPostChargeKey(postId)}@r2`]);
    expect((await prisma.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).balanceCredits.toNumber()).toBe(before - 2);
  });
  it("caller rollback leaves no charge and retry charges exactly once", async () => {
    const id = `${uid}-rollback`;
    await expect(prisma.$transaction(async tx => { await charge(tx, id); throw new Error("row transaction failed"); })).rejects.toThrow("row transaction failed");
    expect(await prisma.creditLedgerEntry.count({ where: { userId: uid, refId: id } })).toBe(0);
    await prisma.$transaction(tx => charge(tx, id));
    expect(await prisma.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT", refId: id } })).toBe(1);
  });
});


it("retarget adjustments and partial refunds do not replace the canonical attempt", async () => {
  const id = `${uid}-retarget`;
  await prisma.$transaction(tx => charge(tx, id));
  await prisma.$transaction(tx => reconcilePremiumPostCharge({ userId: uid, postId: id, plan: "PRO", targetCount: 5, onPremiumRail: true, origin: "CREATOR_API", tx }));
  await Promise.all(Array.from({ length: 4 }, () => prisma.$transaction(tx => charge(tx, id))));
  await refundCredits({ userId: uid, refType: "SCHEDULED_POST", refId: id, credits: 0.5, idempotencyKey: `${id}-partial` });
  await prisma.$transaction(tx => charge(tx, id));
  const entries = await prisma.creditLedgerEntry.findMany({ where: { userId: uid, refId: id } });
  expect(entries.filter(e => e.type === "DEBIT")).toHaveLength(2);
  expect(entries.reduce((n, e) => n + e.amountCredits.toNumber(), 0)).toBe(-2);
});

it("refund epochs remain ordered beyond one digit, independent of timestamps", async () => {
  const id = `${uid}-epochs`;
  await prisma.$transaction(tx => charge(tx, id));
  for (let index = 1; index <= 6; index++) {
    await refundCredits({ userId: uid, refType: "SCHEDULED_POST", refId: id, idempotencyKey: `${id}-refund-${index}` });
    await Promise.all(Array.from({ length: 3 }, () => prisma.$transaction(tx => charge(tx, id))));
  }
  const debits = await prisma.creditLedgerEntry.findMany({ where: { userId: uid, type: "DEBIT", refId: id } });
  expect(debits).toHaveLength(7);
  expect(debits.map(e => e.idempotencyKey)).toContain(`${scheduledPostChargeKey(id)}@r12`);
});


async function boostedCreator(label: string) {
  const id = `${uid}-${label}`; users.push(id);
  const now = new Date();
  // Anchor deliberately differs from today's date so activation funds the
  // immediate-next key; use yesterday's anchor for month-start runs as well.
  const anchor = now.getUTCDate() === 1 ? 15 : 1;
  const user = await prisma.user.create({ data: { id, email: `${id}@ripple.test`, plan: "PRO", isCreatorEnabled: true, createdAt: new Date(Date.UTC(now.getUTCFullYear() - 1, 0, anchor)) } });
  for (const index of [1, 2]) await prisma.campaign.create({ data: { id: `${id}-campaign-${index}`, userId: id, name: `Fixture ${index}`, fulfilment: "BOOSTED", boostedAt: new Date(now.getTime() - (3 - index) * 1000) } });
  return { id, user, now };
}
it("actual activation funds the first boost period; concurrent sweep/anniversary obey existing charge keys", async () => {
  const { id, user, now } = await boostedCreator("activation");
  const grant = await grantCreditsOnPlanActivation(id, now);
  const containing = billingCycleKey(user, now), next = nextBillingCycleKey(user, now);
  expect(grant.cycleKey).toBe(next);
  const tick = new Date(Date.now() + 1000);
  await Promise.all([runBoostedCampaignCharges({ now: tick }), runBoostedCampaignCharges({ now: tick })]);
  const entries = () => prisma.creditLedgerEntry.findMany({ where: { userId: id, type: "DEBIT", refType: "BOOSTED_CAMPAIGN" } });
  expect((await entries()).map(e => e.cycleKey)).toEqual([containing]);
  await runBoostedCampaignCharges({ now: tick });
  expect(await entries()).toHaveLength(1);
  // Campaign billing remains full-price per anniversary, independent of the
  // credit grant deferral. The pre-existing next grant funds this renewal.
  const anniversary = new Date(`${next}T01:00:00Z`);
  await runBoostedCampaignCharges({ now: anniversary });
  await runBoostedCampaignCharges({ now: anniversary });
  expect((await entries()).map(e => e.cycleKey).sort()).toEqual([containing, next].sort());
  const noGrantPeriod = new Date(anniversary); noGrantPeriod.setUTCMonth(noGrantPeriod.getUTCMonth() + 1);
  await runBoostedCampaignCharges({ now: noGrantPeriod });
  expect(await entries()).toHaveLength(2);
});
it("an unrelated immediate-next grant created outside the containing period cannot authorize a debit", async () => {
  const { id, user, now } = await boostedCreator("unrelated");
  const next = nextBillingCycleKey(user, now);
  await grantCycleCredits({ userId: id, plan: "PRO", cycleKey: next });
  // Synthetic historical event: this timestamp cannot be produced by the
  // canonical activation writer for this next key in this containing period.
  await prisma.creditCycleEvent.updateMany({ where: { userId: id, kind: "GRANT" }, data: { createdAt: new Date(billingPeriodStart(user, now).getTime() - 1) } });
  await runBoostedCampaignCharges({ now: new Date(Date.now() + 1000) });
  expect(await prisma.creditLedgerEntry.count({ where: { userId: id, type: "DEBIT" } })).toBe(0);
  expect(await prisma.campaign.count({ where: { userId: id, fulfilment: "BOOSTED" } })).toBe(2);
});
