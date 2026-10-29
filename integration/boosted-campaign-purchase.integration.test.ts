import { afterAll, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";

/**
 * BOOSTED POSTING HAS ENDED (#1834, owner 2026-10-21: "prevent peopel from
 * using boosted or making boosted campaigns"). `boostCampaign` was the only
 * writer of a BOOSTED deal and of a BOOSTED_CAMPAIGN debit. The purchase,
 * rollback, slot-race and refusal scenarios this file used to hold exercised
 * that writer, which production can no longer reach. What stays is the fence:
 * concurrent purchases are refused RETIRED, move no money and leave the deal
 * NORMAL.
 */
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./db")).makeTestPrisma() }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: async () => {} }));
vi.mock("@/lib/notification-service", () => ({ createNotification: async () => ({ ok: true }) }));
vi.mock("@/lib/site-settings", () => ({ getPartnerCallBookingUrl: async () => null }));
import { prisma as workerDb } from "@/lib/prisma";
import { boostCampaign, BOOSTED_RETIRED_MESSAGE } from "@/lib/plan/boosted-campaign-billing";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { billingCycleKey } from "@/lib/credits/billing-cycle";

const db = makeTestPrisma();
const NOW = new Date("2026-09-07T10:00:00Z");
const userId = `boost-purchase-${process.pid}-${Date.now()}`;

afterAll(async () => {
  await db.creditLedgerEntry.deleteMany({ where: { userId } });
  await db.creditCycleEvent.deleteMany({ where: { userId } });
  await db.creditAccount.deleteMany({ where: { userId } });
  await db.campaign.deleteMany({ where: { userId } });
  await db.user.deleteMany({ where: { id: userId } });
  await db.$disconnect(); await workerDb.$disconnect();
});

it("refuses every concurrent boost RETIRED, with no debit and the deal left NORMAL", async () => {
  const user = await db.user.create({ data: { id: userId, email: `${userId}@ripple.test`, role: "CREATOR", plan: "PRO", createdAt: NOW, stripeSubscriptionId: `sub_${userId}` } });
  await grantCycleCredits({ userId, plan: "PRO", cycleKey: billingCycleKey(user, NOW), credits: 90 });
  const campaign = await db.campaign.create({ data: { userId, name: "Draft setup" } });
  const balance = async () => Number((await db.creditAccount.findUniqueOrThrow({ where: { userId } })).balanceCredits);
  const before = await balance();

  const results = await Promise.all(Array.from({ length: 8 }, () => boostCampaign({ userId, plan: "PRO", campaignId: campaign.id, now: NOW, maxChargeCredits: 30 })));

  for (const r of results) expect(r).toEqual({ ok: false, reason: "RETIRED", message: BOOSTED_RETIRED_MESSAGE });
  expect(await db.creditLedgerEntry.count({ where: { userId, type: "DEBIT" } })).toBe(0);
  expect(await balance()).toBe(before);
  expect(await db.campaign.findUniqueOrThrow({ where: { id: campaign.id } })).toMatchObject({ fulfilment: "NORMAL", boostedAt: null });
});
