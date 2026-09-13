import { afterAll, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";

vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./db")).makeTestPrisma() }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: async () => undefined }));
vi.mock("@/lib/notification-service", () => ({ createNotification: async () => ({ ok: true }) }));
vi.mock("@/lib/site-settings", () => ({ getPartnerCallBookingUrl: async () => null }));

import { prisma as workerDb } from "@/lib/prisma";
import { runBoostedCampaignCharges } from "@/lib/plan/boosted-campaign-billing";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { billingCycleKey } from "@/lib/credits/billing-cycle";

const db = makeTestPrisma();
const now = new Date("2026-09-13T10:00:00Z");
const prefix = `boost-retention-${process.pid}-${Date.now()}`;
const creatorId = `${prefix}-creator`;
const adminId = `${prefix}-admin`;
const campaignIds = [`${prefix}-included`, `${prefix}-extra`];
const mappingId = `${prefix}-mapping`;
const remoteCreatorId = 900_000_000 + (process.pid % 99_999);
const remoteAccountId = 800_000_000 + (process.pid % 99_999);
const accountId = `${prefix}-account`;

afterAll(async () => {
  await db.swelloAccountMapping.deleteMany({ where: { id: mappingId } });
  await db.swelloCreatorMapping.deleteMany({ where: { id: `${prefix}-creator-map` } });
  await db.connectedAccount.deleteMany({ where: { id: accountId } });
  await db.campaign.deleteMany({ where: { id: { in: campaignIds } } });
  const credit = await db.creditAccount.findUnique({ where: { userId: creatorId }, select: { id: true } });
  if (credit) {
    await db.creditLedgerEntry.deleteMany({ where: { creditAccountId: credit.id } });
    await db.creditCycleEvent.deleteMany({ where: { creditAccountId: credit.id } });
    await db.creditAccount.delete({ where: { id: credit.id } });
  }
  await db.user.deleteMany({ where: { id: { in: [creatorId, adminId] } } });
  await Promise.all([db.$disconnect(), workerDb.$disconnect()]);
});

it("moves an unaffordable monthly Boosted deal to Normal without disconnecting its Boosted account or mapping", async () => {
  const creator = await db.user.create({ data: { id: creatorId, email: `${creatorId}@ripple.test`, role: "CREATOR", plan: "PRO", createdAt: now, stripeSubscriptionId: `sub-${prefix}` } });
  await db.user.create({ data: { id: adminId, email: `${adminId}@ripple.test`, role: "BRAND", adminRole: "ADMIN" } });
  await grantCycleCredits({ userId: creatorId, plan: "PRO", cycleKey: billingCycleKey(creator, now), credits: 10 });
  await db.campaign.createMany({ data: [
    { id: campaignIds[0], userId: creatorId, name: "Included", fulfilment: "BOOSTED", boostedAt: new Date("2026-08-01T00:00:00Z") },
    { id: campaignIds[1], userId: creatorId, name: "Extra", fulfilment: "BOOSTED", boostedAt: new Date("2026-08-02T00:00:00Z") },
  ] });
  await db.swelloCreatorMapping.create({ data: { id: `${prefix}-creator-map`, creatorUserId: creatorId, campaignId: campaignIds[1], remoteCreatorId, verifiedByUserId: adminId } });
  await db.connectedAccount.create({ data: { id: accountId, userId: creatorId, campaignId: campaignIds[1], platform: "INSTAGRAM", platformUserId: `partner:swello:${remoteAccountId}`, username: "retained", provider: "PARTNER", providerAccountId: String(remoteAccountId), accessToken: "", disconnectedAt: null } });
  await db.swelloAccountMapping.create({ data: { id: mappingId, creatorMappingId: `${prefix}-creator-map`, connectedAccountId: accountId, remoteAccountId, platform: "INSTAGRAM", schedulable: true, observedAt: now, facebookLinked: true } });

  const accountBefore = await db.connectedAccount.findUniqueOrThrow({ where: { id: accountId } });
  const mappingBefore = await db.swelloAccountMapping.findUniqueOrThrow({ where: { id: mappingId } });
  const balanceBefore = Number((await db.creditAccount.findUniqueOrThrow({ where: { userId: creatorId } })).balanceCredits);

  expect(await runBoostedCampaignCharges({ now })).toMatchObject({ included: 1, charged: 0, suspended: 1, chargedCredits: 0 });
  expect(await db.campaign.findUniqueOrThrow({ where: { id: campaignIds[1] } })).toMatchObject({ fulfilment: "NORMAL", boostedAt: null });
  expect(Number((await db.creditAccount.findUniqueOrThrow({ where: { userId: creatorId } })).balanceCredits)).toBe(balanceBefore);
  expect(await db.creditLedgerEntry.count({ where: { userId: creatorId, refType: "BOOSTED_CAMPAIGN" } })).toBe(0);
  expect(await db.connectedAccount.findUniqueOrThrow({ where: { id: accountId } })).toEqual(accountBefore);
  expect(await db.swelloAccountMapping.findUniqueOrThrow({ where: { id: mappingId } })).toEqual(mappingBefore);
});
