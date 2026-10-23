import { describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import { downgradeExpiredUnpaidMax } from "@/lib/plan/unpaid-trial-downgrade";
import { needsFreePlanUpgrade } from "@/lib/trial-gate";
import { needsCreatorTrialOffer } from "@/lib/plan/creator-trial-rollout";

const NOW = new Date("2026-09-24T20:00:00.000Z");
const DAY = 86_400_000;

async function checkRow(
  suffix: string,
  data: Omit<Prisma.UserCreateInput, "email">,
  verifiedCustomerId: string | null,
  expectedChanged: boolean,
) {
  await expect(prisma.$transaction(async (tx) => {
    const user = await tx.user.create({ data: { email: `qa-unpaid-max-${suffix}-${crypto.randomUUID()}@example.test`, ...data } });
    const changed = await downgradeExpiredUnpaidMax(
      user.id, NOW, verifiedCustomerId, (args) => tx.user.updateMany(args),
    );
    expect(changed).toBe(expectedChanged);
    const after = await tx.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(after.plan).toBe(expectedChanged ? "FREE" : "MAX");
    expect(after.trialDecisionMade).toBe(false);
    if (expectedChanged) {
      expect(needsFreePlanUpgrade(after)).toBe(true);
    }
    throw new Error("rollback QA row");
  })).rejects.toThrow("rollback QA row");
}

describe("expired MAX downgrade against PostgreSQL", () => {
  it("changes an unpaid legacy trial at the exact expiry, but not before", async () => {
    await checkRow("legacy-due", { role: "CREATOR", plan: "MAX", trialEndsAt: NOW }, null, true);
    await checkRow("legacy-active", { role: "CREATOR", plan: "MAX", trialEndsAt: new Date(NOW.getTime() + 1) }, null, false);
  });

  it("uses acceptedAt plus seven days, regardless of an old legacy clock", async () => {
    await checkRow("rollout-due", { role: "CREATOR", plan: "MAX", creatorTrialAcceptedAt: new Date(NOW.getTime() - 7 * DAY), trialEndsAt: new Date(NOW.getTime() - DAY) }, null, true);
    await checkRow("rollout-active", { role: "CREATOR", plan: "MAX", creatorTrialAcceptedAt: new Date(NOW.getTime() - 7 * DAY + 1), trialEndsAt: new Date(NOW.getTime() - DAY) }, null, false);
  });

  it("persists FREE for a due rollout offer without an accepted trial", async () => {
    expect(needsCreatorTrialOffer({ creatorTrialOfferAt: NOW, creatorTrialAcceptedAt: null, creatorTrialCompletedAt: null, stripeSubscriptionId: null }, NOW)).toBe(true);
    await checkRow("offer-due", { role: "CREATOR", plan: "MAX", creatorTrialOfferAt: NOW }, null, true);
    await checkRow("offer-future", { role: "CREATOR", plan: "MAX", creatorTrialOfferAt: new Date(NOW.getTime() + 1) }, null, false);
    await checkRow("offer-with-legacy-trial", { role: "CREATOR", plan: "MAX", creatorTrialOfferAt: NOW, trialEndsAt: new Date(NOW.getTime() + DAY) }, null, true);
  });

  it("preserves paid, granted, brand, and unverified customer rows", async () => {
    const base = { role: "CREATOR" as const, plan: "MAX" as const, trialEndsAt: NOW };
    await checkRow("paid", { ...base, stripeSubscriptionId: "sub_paid" }, null, false);
    await checkRow("grant", { ...base, stripeSubscriptionId: "admin-override" }, null, false);
    await checkRow("brand", { ...base, role: "BRAND" }, null, false);
    await checkRow("brand-creator", { ...base, role: "BRAND", isCreatorEnabled: true }, null, true);
    await checkRow("customer", { ...base, stripeCustomerId: `cus_${crypto.randomUUID()}` }, null, false);
  });

  it("accepts proof for only the matching customer and is idempotent", async () => {
    await expect(prisma.$transaction(async (tx) => {
      const customer = `cus_${crypto.randomUUID()}`;
      const user = await tx.user.create({ data: { email: `qa-unpaid-max-customer-${crypto.randomUUID()}@example.test`, role: "CREATOR", plan: "MAX", trialEndsAt: NOW, stripeCustomerId: customer } });
      const update = (args: Parameters<typeof tx.user.updateMany>[0]) => tx.user.updateMany(args);
      expect(await downgradeExpiredUnpaidMax(user.id, NOW, "cus_other", update)).toBe(false);
      expect(await downgradeExpiredUnpaidMax(user.id, NOW, customer, update)).toBe(true);
      expect(await downgradeExpiredUnpaidMax(user.id, NOW, customer, update)).toBe(false);
      throw new Error("rollback QA row");
    })).rejects.toThrow("rollback QA row");
  });

  it("refuses a stale nonpayment check after a webhook or grant changes the row", async () => {
    for (const marker of ["sub_new", "admin-override"]) {
      await expect(prisma.$transaction(async (tx) => {
        const customer = `cus_${crypto.randomUUID()}`;
        const user = await tx.user.create({ data: { email: `qa-unpaid-max-race-${crypto.randomUUID()}@example.test`, role: "CREATOR", plan: "MAX", trialEndsAt: NOW, stripeCustomerId: customer } });
        // The Stripe read happened before this competing write. The final
        // downgrade must recheck the live marker inside its UPDATE predicate.
        await tx.user.update({ where: { id: user.id }, data: { stripeSubscriptionId: marker } });
        expect(await downgradeExpiredUnpaidMax(user.id, NOW, customer, (args) => tx.user.updateMany(args))).toBe(false);
        expect((await tx.user.findUniqueOrThrow({ where: { id: user.id } })).plan).toBe("MAX");
        throw new Error("rollback QA row");
      })).rejects.toThrow("rollback QA row");
    }
  });
});
