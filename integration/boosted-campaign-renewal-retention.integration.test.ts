import { afterAll, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";

/**
 * BOOSTED POSTING HAS ENDED (#1834, owner 2026-10-21: "disable the credits
 * system except for editing"). The worker no longer schedules the boosted
 * renewal sweep, and `runBoostedCampaignCharges` is its second lock: it reads
 * nothing, charges nothing, writes nothing. The renewal/suspension scenario
 * this file used to hold is unreachable; what stays is that a deal still
 * marked BOOSTED is neither charged nor rewritten by the sweep.
 */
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
const creatorId = `boost-retention-${process.pid}-${Date.now()}`;

afterAll(async () => {
  await db.campaign.deleteMany({ where: { userId: creatorId } });
  await db.creditLedgerEntry.deleteMany({ where: { userId: creatorId } });
  await db.creditCycleEvent.deleteMany({ where: { userId: creatorId } });
  await db.creditAccount.deleteMany({ where: { userId: creatorId } });
  await db.user.deleteMany({ where: { id: creatorId } });
  await Promise.all([db.$disconnect(), workerDb.$disconnect()]);
});

it("the retired renewal sweep charges nothing and leaves a BOOSTED deal untouched", async () => {
  const creator = await db.user.create({ data: { id: creatorId, email: `${creatorId}@ripple.test`, role: "CREATOR", plan: "PRO", createdAt: now, stripeSubscriptionId: `sub-${creatorId}` } });
  await grantCycleCredits({ userId: creatorId, plan: "PRO", cycleKey: billingCycleKey(creator, now), credits: 90 });
  const deal = await db.campaign.create({ data: { userId: creatorId, name: "Extra", fulfilment: "BOOSTED", boostedAt: new Date("2026-08-02T00:00:00Z") } });
  const ledgerBefore = await db.creditLedgerEntry.count({ where: { userId: creatorId } });

  expect(await runBoostedCampaignCharges({ now })).toMatchObject({ scanned: 0, charged: 0, suspended: 0, chargedCredits: 0 });
  expect(await db.creditLedgerEntry.count({ where: { userId: creatorId } })).toBe(ledgerBefore);
  expect(await db.campaign.findUniqueOrThrow({ where: { id: deal.id } })).toEqual(deal);
});
