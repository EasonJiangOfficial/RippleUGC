import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { facebookResourceSelection, type FacebookResourceKind } from "@/lib/partner-analytics/facebook-resource-kind";
import { campaignConnectMode, CAMPAIGN_CONNECT_MODE } from "./admin-connect-policy";
import { normalizeFacebookAccountUrl as normalizeUrl } from "@/lib/scrape/facebook-account-url";

export class BoostedFacebookScrapeSourceRefusal extends Error {
  constructor(readonly reason: "NOT_BOOSTED" | "ACCOUNT_NOT_AVAILABLE" | "INVALID_URL") {
    super(reason === "NOT_BOOSTED"
      ? "This analytics source is only available for a Boosted UGC Deal."
      : reason === "ACCOUNT_NOT_AVAILABLE"
        ? "Choose a live partner Instagram account attached to this UGC Deal."
        : "Enter a Facebook Page or public-profile URL.");
  }
}

export function normalizeFacebookAccountUrl(input: string): string {
  try {
    return normalizeUrl(input);
  } catch { throw new BoostedFacebookScrapeSourceRefusal("INVALID_URL"); }
}

/** Admin authentication happens at the route; this writer enforces deal-owner and account scope. */
export async function saveBoostedFacebookScrapeSource(input: {
  campaignId: string;
  connectedAccountId: string;
  facebookScrapeUrl: string | null;
  facebookResourceKind: FacebookResourceKind;
}) {
  const normalizedUrl = input.facebookScrapeUrl === null ? null : normalizeFacebookAccountUrl(input.facebookScrapeUrl);
  if (normalizedUrl?.includes("/profile.php?") && input.facebookResourceKind !== "PROFILE") {
    throw new BoostedFacebookScrapeSourceRefusal("INVALID_URL");
  }
  return prisma.$transaction(async tx => {
    const initial = await tx.campaign.findUnique({ where: { id: input.campaignId }, select: { userId: true } });
    if (!initial) throw new BoostedFacebookScrapeSourceRefusal("NOT_BOOSTED");
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${initial.userId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${input.campaignId} FOR UPDATE`;
    const campaign = await tx.campaign.findUnique({ where: { id: input.campaignId }, select: {
      userId: true, fulfilment: true, archivedAt: true, masterCampaignId: true,
    } });
    if (!campaign || campaign.userId !== initial.userId || campaignConnectMode(campaign) !== CAMPAIGN_CONNECT_MODE.ADMIN_CONTROLLED) {
      throw new BoostedFacebookScrapeSourceRefusal("NOT_BOOSTED");
    }
    await tx.$queryRaw`SELECT id FROM "ConnectedAccount" WHERE id=${input.connectedAccountId} FOR UPDATE`;
    const account = await tx.connectedAccount.findFirst({
      where: { id: input.connectedAccountId, userId: campaign.userId, campaignId: input.campaignId, platform: "INSTAGRAM", provider: "PARTNER", disconnectedAt: null },
      select: { id: true },
    });
    if (!account) throw new BoostedFacebookScrapeSourceRefusal("ACCOUNT_NOT_AVAILABLE");
    await tx.connectedAccount.update({
      where: { id: account.id },
      data: {
        boostedFacebookScrapeUrl: normalizedUrl,
        boostedFacebookSyncState: normalizedUrl ? facebookResourceSelection(input.facebookResourceKind) : Prisma.DbNull,
      },
    });
    return { ok: true as const, connectedAccountId: account.id, facebookScrapeUrl: normalizedUrl, facebookResourceKind: input.facebookResourceKind };
  });
}
