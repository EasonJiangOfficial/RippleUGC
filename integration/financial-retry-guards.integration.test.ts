import { beforeAll, afterAll, it, expect, vi } from "vitest";
vi.mock("@/lib/prisma", async () => {
  const { makeTestPrisma } = await import("./db");
  return { prisma: makeTestPrisma() };
});
import { prisma } from "@/lib/prisma";
vi.mock("@/lib/notification-service", () => ({ createNotification: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(), resolveAlert: vi.fn() }));
import { runBoostedCampaignCharges } from "@/lib/plan/boosted-campaign-billing";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { recordScheduledPostsCreated, reconcilePremiumPostCharge } from "@/lib/scheduling/hooks";
import { HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";

/**
 * BOOSTED POSTING HAS ENDED (#1834, owner 2026-10-21: "disable the credits
 * system except for editing ... for posting boosted posting no longer
 * exists"). This file used to prove the PREMIUM_POST create-hook charge, its
 * retarget reconciliation and refund epochs, and the BOOSTED_CAMPAIGN renewal
 * sweep under real Postgres locking. Every one of those writers is now a
 * no-op, so those scenarios are unreachable. What stays is the fence, and it is
 * live behaviour for every creator: posting moves no money, however often the
 * hook is retried, and the boosted sweep charges nothing.
 */
const uid = `financial-retry-${process.pid}-${Date.now()}`;
const postId = `${uid}-post`;
beforeAll(async () => {
  for (const name of HANDOFF_SHEET_ENV_VARS) vi.stubEnv(name, `test-${name}`);
  await prisma.user.create({ data: { id: uid, email: `${uid}@ripple.test`, plan: "PRO", isCreatorEnabled: true } });
  await prisma.campaign.create({ data: { id: `${uid}-campaign`, userId: uid, name: "Fixture", fulfilment: "BOOSTED", boostedAt: new Date() } });
  await grantCycleCredits({ userId: uid, plan: "PRO", cycleKey: "2026-09-07" });
});
afterAll(async () => {
  await prisma.creditLedgerEntry.deleteMany({ where: { userId: uid } });
  await prisma.creditCycleEvent.deleteMany({ where: { userId: uid } });
  await prisma.creditAccount.deleteMany({ where: { userId: uid } });
  await prisma.campaign.deleteMany({ where: { userId: uid } });
  await prisma.user.deleteMany({ where: { id: uid } });
  await prisma.$disconnect(); vi.unstubAllEnvs();
});

it("posting, retargeting and the boosted sweep move no credits, however often they run", async () => {
  const balance = async () => (await prisma.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).balanceCredits.toNumber();
  const before = await balance();
  await Promise.all(Array.from({ length: 6 }, () => prisma.$transaction(tx => recordScheduledPostsCreated({ origin: "CREATOR_API", userId: uid, campaignId: `${uid}-campaign`, hasVideo: true, hasTargets: true, willPublish: true, premiumRail: true, campaignBoosted: true, targetCount: 4, plan: "PRO", tx }, [postId]), { timeout: 15000 })));
  expect(await prisma.$transaction(tx => reconcilePremiumPostCharge({ userId: uid, postId, plan: "PRO", targetCount: 5, onPremiumRail: true, origin: "CREATOR_API", tx }))).toEqual({ charged: 0, refunded: 0, netCredits: 0 });
  await Promise.all([runBoostedCampaignCharges({ now: new Date() }), runBoostedCampaignCharges({ now: new Date() })]);
  expect(await prisma.creditLedgerEntry.count({ where: { userId: uid, type: { not: "GRANT" } } })).toBe(0);
  expect(await balance()).toBe(before);
});
