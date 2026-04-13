/**
 * Auto-add brand creators as inspiration sources when a creator joins a brand campaign.
 */
import { prisma } from "@/lib/prisma";

export async function autoAddBrandCreatorsAsInspirationSources(
  campaignId: string,
  newCreatorId: string
): Promise<void> {
  try {
    const campaign = await prisma.campaign.findUnique({
      where: { id: campaignId },
      select: { brandId: true },
    });

    if (!campaign?.brandId) return;

    const brandId = campaign.brandId;

    // Find all other creators in this brand's campaigns (excluding the new creator)
    const brandCampaigns = await prisma.campaign.findMany({
      where: {
        brandId,
        userId: { not: newCreatorId },
      },
      select: {
        id: true,
        userId: true,
      },
    });

    const otherCreatorIds = [...new Set(brandCampaigns.map((c) => c.userId))];

    // Find connected accounts for other creators
    const otherAccounts = await prisma.connectedAccount.findMany({
      where: {
        userId: { in: otherCreatorIds },
        disconnectedAt: null,
      },
      select: {
        platform: true,
        username: true,
      },
    });

    // For each other creator's account, create PublicCreator + InspirationSource for the new creator's campaign
    for (const account of otherAccounts) {
      const publicCreator = await prisma.publicCreator.upsert({
        where: {
          platform_username: {
            platform: account.platform,
            username: account.username,
          },
        },
        create: {
          platform: account.platform,
          username: account.username,
        },
        update: {},
      });

      await prisma.inspirationSource
        .upsert({
          where: {
            campaignId_publicCreatorId: {
              campaignId,
              publicCreatorId: publicCreator.id,
            },
          },
          create: {
            campaignId,
            publicCreatorId: publicCreator.id,
            platform: account.platform,
            username: account.username,
          },
          update: {},
        })
        .catch(() => {
          // Ignore unique constraint violations
        });
    }

    // Reverse: add the new creator as inspiration source for other brand creators' campaigns
    const newCreatorAccounts = await prisma.connectedAccount.findMany({
      where: {
        userId: newCreatorId,
        disconnectedAt: null,
      },
      select: {
        platform: true,
        username: true,
      },
    });

    const otherCampaignIds = brandCampaigns.map((c) => c.id);

    for (const account of newCreatorAccounts) {
      const publicCreator = await prisma.publicCreator.upsert({
        where: {
          platform_username: {
            platform: account.platform,
            username: account.username,
          },
        },
        create: {
          platform: account.platform,
          username: account.username,
        },
        update: {},
      });

      for (const otherCampaignId of otherCampaignIds) {
        await prisma.inspirationSource
          .upsert({
            where: {
              campaignId_publicCreatorId: {
                campaignId: otherCampaignId,
                publicCreatorId: publicCreator.id,
              },
            },
            create: {
              campaignId: otherCampaignId,
              publicCreatorId: publicCreator.id,
              platform: account.platform,
              username: account.username,
            },
            update: {},
          })
          .catch(() => {
            // Ignore unique constraint violations
          });
      }
    }
  } catch {
    // Never let inspiration failures block the join flow
  }
}
