/**
 * Resolve the campaign that holds messaging configuration for a post's
 * campaign.
 *
 * Extracted from lib/messaging/index.ts so secondary senders (the shared
 * feedback poster in ./feedback.ts) can resolve the brand-master campaign
 * WITHOUT importing the dispatcher barrel (which imports them back — that
 * would be an import cycle). The dispatcher re-exports this for the existing
 * import sites.
 *
 * For brand campaigns (`brandId != null`), the BRAND's master campaign
 * (`userId == brandId`) is the single source of truth — every creator copy
 * routes approval to the brand's connected workspace. For personal (non-brand)
 * campaigns, the creator's own campaign holds the config. If a brand campaign
 * has no master row, we fall back to the campaign itself so test/legacy setups
 * still work.
 */
import { prisma } from "@/lib/prisma";

export async function resolveMessagingSourceCampaignId(
  campaignId: string,
): Promise<string | null> {
  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: { id: true, brandId: true },
  });
  if (!campaign) return null;
  if (!campaign.brandId) return campaign.id;

  const master = await prisma.campaign.findFirst({
    where: { brandId: campaign.brandId, userId: campaign.brandId },
    select: { id: true },
  });
  return master?.id ?? campaign.id;
}
