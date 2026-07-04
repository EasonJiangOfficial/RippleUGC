/**
 * Sponsored campaign card click-through tracking (#128).
 *
 * Records when a creator opens a brand-sponsored campaign from the dashboard
 * card. MONEY-FREE — timestamps only, no earnings data.
 */
import { prisma } from "@/lib/prisma";
import { isPartneredBrandCampaign } from "@/lib/campaign-categories";
import type { CategorizableCampaign } from "@/lib/campaign-categories";

export function isSponsoredCampaignCard(
  campaign: CategorizableCampaign & {
    brand?: { orgType?: "BRAND" | "COMMUNITY" | null } | null;
  },
): boolean {
  return isPartneredBrandCampaign(campaign);
}

export async function recordSponsoredCampaignClick(
  campaignId: string,
  userId: string,
): Promise<void> {
  await prisma.sponsoredCampaignClick.create({
    data: { campaignId, userId },
  });
}

export async function getSponsoredClickStats(
  campaignId: string,
  userId: string,
): Promise<{ totalClicks: number; yourClicks: number }> {
  const [totalClicks, yourClicks] = await Promise.all([
    prisma.sponsoredCampaignClick.count({ where: { campaignId } }),
    prisma.sponsoredCampaignClick.count({ where: { campaignId, userId } }),
  ]);
  return { totalClicks, yourClicks };
}
