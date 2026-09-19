/**
 * Load the trial-conversion rows for GET /api/admin.
 *
 * Membership + org-customer checks happen here. Classification is pure
 * (`./trial-conversion.ts`).
 */
import { prisma } from "@/lib/prisma";
import { COMMUNITY_FUNDED_BRAND_ID } from "@/lib/plan-expiry";
import {
  summarizeTrialConversion,
  type TrialConversionSummary,
  type TrialConversionUser,
} from "./trial-conversion";

export async function loadTrialConversionStats(
  now: Date = new Date(),
): Promise<TrialConversionSummary> {
  const [rows, orgCustomers, catalystMemberships] = await Promise.all([
    prisma.user.findMany({
      where: {
        role: { not: "BRAND" },
        OR: [
          { trialEndsAt: { not: null } },
          { creatorTrialGrantedAt: { not: null } },
          { creatorTrialAcceptedAt: { not: null } },
        ],
      },
      select: {
        id: true,
        trialEndsAt: true,
        creatorTrialGrantedAt: true,
        creatorTrialAcceptedAt: true,
        stripeSubscriptionId: true,
        stripePriceAmountCents: true,
        stripeCustomerId: true,
        role: true,
        isCoachingAccount: true,
      },
    }),
    prisma.user.findMany({
      where: { role: "BRAND", stripeCustomerId: { not: null } },
      select: { stripeCustomerId: true },
    }),
    prisma.brandMembership.findMany({
      where: { brandId: COMMUNITY_FUNDED_BRAND_ID },
      select: { creatorId: true },
    }),
  ]);

  const orgCustomerIds = new Set(
    orgCustomers
      .map((row) => row.stripeCustomerId)
      .filter((id): id is string => Boolean(id)),
  );
  const catalystIds = new Set(catalystMemberships.map((row) => row.creatorId));

  const users: TrialConversionUser[] = rows.map((row) => ({
    trialEndsAt: row.trialEndsAt,
    creatorTrialGrantedAt: row.creatorTrialGrantedAt,
    creatorTrialAcceptedAt: row.creatorTrialAcceptedAt,
    stripeSubscriptionId: row.stripeSubscriptionId,
    stripePriceAmountCents: row.stripePriceAmountCents,
    role: row.role,
    isCoachingAccount: row.isCoachingAccount,
    catalystMember: catalystIds.has(row.id),
    billedOnOrgCustomer: Boolean(
      row.stripeCustomerId && orgCustomerIds.has(row.stripeCustomerId),
    ),
  }));

  return summarizeTrialConversion(users, now);
}
