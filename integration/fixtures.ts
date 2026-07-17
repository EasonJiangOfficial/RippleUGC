import type { PrismaClient } from "@prisma/client";

/**
 * Minimal fixture builders for the pay-cycle real-DB tests. Each builder seeds
 * only the columns the schema actually requires (everything else is defaulted
 * or nullable), so the fixtures stay resilient to unrelated schema drift.
 */

let seq = 0;
function uniqueSuffix(): string {
  seq += 1;
  return `${Date.now().toString(36)}-${seq}-${Math.random().toString(36).slice(2, 8)}`;
}

/** A brand `User` — only `email` is required (unique); everything else defaults. */
export async function createBrandUser(
  prisma: PrismaClient,
): Promise<{ id: string; email: string }> {
  const email = `brand-${uniqueSuffix()}@integration.test`;
  const user = await prisma.user.create({
    data: { email, name: "Integration Brand" },
  });
  return { id: user.id, email: user.email };
}

/** A `Campaign` owned by `brandId` — requires only `userId` + `name`. */
export async function createCampaign(
  prisma: PrismaClient,
  brandId: string,
): Promise<{ id: string }> {
  const campaign = await prisma.campaign.create({
    data: {
      userId: brandId,
      brandId,
      name: `Integration Campaign ${uniqueSuffix()}`,
    },
  });
  return { id: campaign.id };
}

/** An OPEN `PayCycle`. `periodStart` is the racing key for the unique-race test. */
export async function createOpenPayCycle(
  prisma: PrismaClient,
  args: { campaignId: string; brandId: string; periodStart?: Date },
): Promise<{ id: string }> {
  const periodStart = args.periodStart ?? new Date("2026-01-01T00:00:00.000Z");
  const periodEnd = new Date(periodStart.getTime() + 7 * 24 * 60 * 60 * 1000);
  const cycle = await prisma.payCycle.create({
    data: {
      campaignId: args.campaignId,
      brandId: args.brandId,
      frequency: "WEEKLY",
      periodStart,
      periodEnd,
    },
  });
  return { id: cycle.id };
}
