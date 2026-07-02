/**
 * Campaign-niche inheritance (campaign overhaul Phase 1c).
 *
 * A campaign can carry a Niche (Campaign.nicheId, admin-set). Every creator
 * who connects/joins that campaign inherits it onto their PublicCreator rows
 * — the inspiration-domain identity keyed by (platform, username) — via a
 * FILL-IF-NULL write on `popularNicheId`. This is what populates the niche
 * column on the admin inspiration-creators page for organically-connected
 * creators (previously only admin curation ever set it).
 *
 * Notes:
 *   - `popularNicheId` alone does NOT mark a creator popular — `isPopular`
 *     is a separate boolean the popular list gates on; we never touch it.
 *   - Fill-if-null: an admin-curated niche is never overwritten.
 *   - Best-effort: callers treat failures as non-fatal (never block a join).
 */
import { prisma } from "@/lib/prisma";

/**
 * Resolve the niche for a campaign: its own nicheId, else its master's
 * (via the exact masterCampaignId link, else the brand's same-name master).
 */
async function resolveCampaignNicheId(campaignId: string): Promise<string | null> {
  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: {
      nicheId: true,
      masterCampaignId: true,
      brandId: true,
      userId: true,
      name: true,
    },
  });
  if (!campaign) return null;
  if (campaign.nicheId) return campaign.nicheId;

  if (campaign.masterCampaignId) {
    const master = await prisma.campaign.findUnique({
      where: { id: campaign.masterCampaignId },
      select: { nicheId: true },
    });
    if (master?.nicheId) return master.nicheId;
  }
  // Legacy replicas without an exact link: the brand's same-name master.
  if (campaign.brandId && campaign.userId !== campaign.brandId) {
    const master = await prisma.campaign.findFirst({
      where: {
        brandId: campaign.brandId,
        userId: campaign.brandId,
        name: campaign.name,
        archivedAt: null,
      },
      select: { nicheId: true },
    });
    if (master?.nicheId) return master.nicheId;
  }
  return null;
}

/**
 * Stamp the campaign's niche onto the creator's connected accounts'
 * PublicCreator rows (fill-if-null). No-op when the campaign has no niche or
 * the creator has no connected accounts. Never throws.
 */
export async function stampCreatorNicheFromCampaign(
  campaignId: string,
  creatorId: string,
): Promise<void> {
  try {
    const nicheId = await resolveCampaignNicheId(campaignId);
    if (!nicheId) return;

    const accounts = await prisma.connectedAccount.findMany({
      where: { userId: creatorId, disconnectedAt: null },
      select: { platform: true, username: true },
    });
    if (accounts.length === 0) return;

    await prisma.publicCreator.updateMany({
      where: {
        OR: accounts.map((a) => ({
          platform: a.platform,
          username: a.username,
        })),
        popularNicheId: null,
      },
      data: { popularNicheId: nicheId },
    });
  } catch (err) {
    console.error("[niche-stamp] stampCreatorNicheFromCampaign failed:", err);
  }
}
