import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { campaignConnectMode, CAMPAIGN_CONNECT_MODE } from "./admin-connect-policy";

export class BoostedFacebookCrosspostRefusal extends Error {
  constructor(readonly reason: "NOT_BOOSTED" | "ACCOUNT_NOT_AVAILABLE") {
    super(reason === "NOT_BOOSTED" ? "This setting is only available for a Boosted UGC Deal."
      : "Choose a live partner Instagram account attached to this UGC Deal.");
  }
}

/** The per-account API field, filled from the deal: only a partner Instagram row carries the deal value. */
export const partnerInstagramFacebookDefault = (a: { platform: string; provider: string }, deal: boolean) =>
  a.platform === "INSTAGRAM" && a.provider === "PARTNER" ? deal : null;

/** Admin route authenticates the real actor before calling this scoped writer.
 * Writes the deal default (Campaign.boostedFacebookCrosspost). ON is stored even before
 * Facebook is linked: inherit applies the link gate per target at Swello authorization.
 */
export async function saveBoostedFacebookCrosspost(input: {
  campaignId: string; connectedAccountId: string; boostedFacebookCrosspost: boolean;
}) {
  return prisma.$transaction(async tx => {
    const initial = await tx.campaign.findUnique({ where: { id: input.campaignId }, select: { userId: true } });
    if (!initial) throw new BoostedFacebookCrosspostRefusal("NOT_BOOSTED");
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${initial.userId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${input.campaignId} FOR UPDATE`;
    const campaign = await tx.campaign.findUnique({ where: { id: input.campaignId }, select: {
      userId: true, fulfilment: true, archivedAt: true, masterCampaignId: true,
    } });
    if (!campaign || campaign.userId !== initial.userId || campaignConnectMode(campaign) !== CAMPAIGN_CONNECT_MODE.ADMIN_CONTROLLED) throw new BoostedFacebookCrosspostRefusal("NOT_BOOSTED");
    await tx.$queryRaw`SELECT id FROM "ConnectedAccount" WHERE id=${input.connectedAccountId} FOR UPDATE`;
    const account = await tx.connectedAccount.findFirst({ where: {
      id: input.connectedAccountId, userId: campaign.userId, campaignId: input.campaignId,
      platform: "INSTAGRAM", provider: "PARTNER", disconnectedAt: null,
    }, select: { id: true } });
    if (!account) throw new BoostedFacebookCrosspostRefusal("ACCOUNT_NOT_AVAILABLE");
    await tx.campaign.update({ where: { id: input.campaignId }, data: { boostedFacebookCrosspost: input.boostedFacebookCrosspost } });
    return { ok: true as const, connectedAccountId: account.id, boostedFacebookCrosspost: input.boostedFacebookCrosspost };
  });
}

/** Called only by authorizeSwelloSchedule, inside its transaction, after the
 * schedule snapshot has locked User → Campaign → Post → targets → mappings.
 * A NULL target follows the deal until then; this stamps the deal's effective
 * value so stamp, price and request body are one decision.
 * effective = (deal ON) AND (Swello mapping facebookLinked === true). Fills NULL targets only,
 * so an explicit per-post choice always wins. A target with no Swello mapping stays NULL.
 * Returns the number of targets it stamped.
 */
export async function inheritBoostedFacebookCrosspostForNewTargets(
  tx: Prisma.TransactionClient,
  input: { scheduledPostId: string; userId: string } & ({ newTargetIds: readonly string[] } | { createdPost: true }),
) {
  if ("newTargetIds" in input && input.newTargetIds.length === 0) return 0;
  const post = await tx.scheduledPost.findUnique({ where: { id: input.scheduledPostId }, select: {
    userId: true, premiumRail: true, campaignId: true, publishTransport: true, publishHandoff: true,
    campaign: { select: { boostedFacebookCrosspost: true } },
  } });
  if (!post || post.userId !== input.userId || !post.premiumRail || !post.campaignId ||
      (post.publishTransport !== null && post.publishTransport !== undefined && post.publishTransport !== "SWELLO_PENDING") || post.publishHandoff) return 0;
  const targets = await tx.postTarget.findMany({ where: { ...("newTargetIds" in input ? { id: { in: [...input.newTargetIds] } } : {}), scheduledPostId: input.scheduledPostId, igFacebookCrosspost: null,
    connectedAccount: { userId: input.userId, campaignId: post.campaignId, provider: "PARTNER", platform: "INSTAGRAM", disconnectedAt: null },
  }, select: { id: true, connectedAccount: { select: { swelloAccountMapping: { select: { facebookLinked: true } } } } } });
  let stamped = 0;
  for (const target of targets) {
    const mapping = target.connectedAccount.swelloAccountMapping;
    if (!mapping) continue;
    const choice = post.campaign?.boostedFacebookCrosspost === true && mapping.facebookLinked === true;
    stamped += (await tx.postTarget.updateMany({ where: { id: target.id, scheduledPostId: input.scheduledPostId, igFacebookCrosspost: null }, data: { igFacebookCrosspost: choice } })).count;
  }
  return stamped;
}
