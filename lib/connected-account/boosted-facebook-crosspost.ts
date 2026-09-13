import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { campaignConnectMode, CAMPAIGN_CONNECT_MODE } from "./admin-connect-policy";
import { lockSwelloInstagramInTx } from "@/lib/swello/instagram-settings";
import { SwelloTikTokSettingsRefusal } from "@/lib/swello/tiktok-settings";

export class BoostedFacebookCrosspostRefusal extends Error {
  constructor(readonly reason: "NOT_BOOSTED" | "ACCOUNT_NOT_AVAILABLE" | "FACEBOOK_NOT_LINKED") {
    super(reason === "FACEBOOK_NOT_LINKED"
      ? "Link Facebook to this Instagram account in Swello, refresh its accounts, then enable cross-posting."
      : reason === "NOT_BOOSTED" ? "This setting is only available for a Boosted UGC Deal."
        : "Choose a live partner Instagram account attached to this UGC Deal.");
  }
}

/** Admin route authenticates the real actor before calling this scoped writer. */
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
    if (input.boostedFacebookCrosspost) {
      try {
        await lockSwelloInstagramInTx(tx, { userId: campaign.userId, campaignId: input.campaignId, premiumRail: true,
          accountIds: [input.connectedAccountId], settings: { [input.connectedAccountId]: { mode: "SWELLO", facebookCrosspost: true } },
        });
      } catch (error) {
        if (error instanceof SwelloTikTokSettingsRefusal) throw new BoostedFacebookCrosspostRefusal("FACEBOOK_NOT_LINKED");
        throw error;
      }
    }
    await tx.$queryRaw`SELECT id FROM "ConnectedAccount" WHERE id=${input.connectedAccountId} FOR UPDATE`;
    const account = await tx.connectedAccount.findFirst({ where: {
      id: input.connectedAccountId, userId: campaign.userId, campaignId: input.campaignId,
      platform: "INSTAGRAM", provider: "PARTNER", disconnectedAt: null,
    }, select: { id: true } });
    if (!account) throw new BoostedFacebookCrosspostRefusal("ACCOUNT_NOT_AVAILABLE");
    await tx.connectedAccount.update({ where: { id: account.id }, data: { boostedFacebookCrosspost: input.boostedFacebookCrosspost } });
    return { ok: true as const, connectedAccountId: account.id, boostedFacebookCrosspost: input.boostedFacebookCrosspost };
  });
}

/** Only call for newly inserted targets, before Swello ownership/authorization.
 * Persist a copy, so later account-default edits cannot rewrite an existing post.
 */
export async function inheritBoostedFacebookCrosspostForNewTargets(
  tx: Prisma.TransactionClient,
  input: { scheduledPostId: string; userId: string } & ({ newTargetIds: readonly string[] } | { createdPost: true }),
) {
  if ("newTargetIds" in input && input.newTargetIds.length === 0) return;
  const post = await tx.scheduledPost.findUnique({ where: { id: input.scheduledPostId }, select: { userId: true, premiumRail: true, campaignId: true, publishTransport: true, publishHandoff: true } });
  if (!post || post.userId !== input.userId || !post.premiumRail || !post.campaignId ||
      (post.publishTransport !== null && post.publishTransport !== undefined && post.publishTransport !== "SWELLO_PENDING") || post.publishHandoff) return;
  const targets = await tx.postTarget.findMany({ where: { ...("newTargetIds" in input ? { id: { in: [...input.newTargetIds] } } : {}), scheduledPostId: input.scheduledPostId, igFacebookCrosspost: null,
    connectedAccount: { userId: input.userId, campaignId: post.campaignId, provider: "PARTNER", platform: "INSTAGRAM", disconnectedAt: null },
  }, select: { id: true, connectedAccount: { select: { boostedFacebookCrosspost: true } } } });
  for (const target of targets) {
    const choice = target.connectedAccount.boostedFacebookCrosspost;
    if (typeof choice !== "boolean") continue;
    await tx.postTarget.updateMany({ where: { id: target.id, scheduledPostId: input.scheduledPostId, igFacebookCrosspost: null }, data: { igFacebookCrosspost: choice } });
  }
}
