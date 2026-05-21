/**
 * Publish-time campaign-integrity guard — closes a campaign-delete TOCTOU race.
 *
 * The campaign DELETE route (app/api/campaigns/[id]/route.ts) does a pre-flight
 * count of active posts, then calls dissolveCampaign(). A publish-post job that
 * is enqueued (or fires) in the window between that count and the dissolution
 * still holds an in-memory snapshot of the post + connected account with valid
 * tokens — so without a re-check it would publish to an account that has been
 * detached from a campaign the user just deleted.
 *
 * dissolveCampaign() (and the schema's onDelete: SetNull) clears
 * ScheduledPost.campaignId and ConnectedAccount.campaignId when a campaign is
 * removed. This guard re-reads both from the DB at publish time:
 *
 *   - If the post had NO campaign to begin with (campaignId was already null
 *     when the job loaded it), there is nothing to invalidate → intact.
 *   - If the post HAD a campaign, that campaign must still exist AND the
 *     target's connected account must still be attached to that same campaign.
 *     If either is no longer true, the campaign was deleted mid-flight → the
 *     target must NOT publish.
 */
import { prisma } from "@/lib/prisma";
import type { Prisma, PrismaClient } from "@prisma/client";

export interface CampaignIntactResult {
  /** True when it is safe to publish this target. */
  intact: boolean;
  /** Human-readable reason when `intact` is false. */
  reason?: string;
}

/**
 * Either the Prisma singleton or an interactive-transaction client. Callers
 * that need the integrity check to serialize against another transaction
 * (e.g. the retry-target route racing dissolveCampaign) pass their `tx`.
 */
type PrismaLike =
  | PrismaClient
  | Prisma.TransactionClient;

/**
 * Re-verify, at publish time, that a target's campaign was not deleted between
 * job enqueue and execution.
 *
 * @param originalCampaignId - the post's campaignId captured when the publish
 *   job first loaded the post. `null` means the post had no campaign — always
 *   intact (nothing could have been dissolved).
 * @param connectedAccountId - the target's connected account.
 * @param client - optional Prisma client. Pass an interactive-transaction
 *   client to make this check serialize within that transaction (used by the
 *   retry-target route to race-proof against dissolveCampaign). Defaults to
 *   the Prisma singleton.
 */
export async function verifyTargetCampaignIntact(
  originalCampaignId: string | null,
  connectedAccountId: string,
  client: PrismaLike = prisma,
): Promise<CampaignIntactResult> {
  // Post never belonged to a campaign — a campaign delete cannot affect it.
  if (!originalCampaignId) {
    return { intact: true };
  }

  // Re-read the campaign and the account's current campaign link in parallel.
  const [campaign, account] = await Promise.all([
    client.campaign.findUnique({
      where: { id: originalCampaignId },
      select: { id: true },
    }),
    client.connectedAccount.findUnique({
      where: { id: connectedAccountId },
      select: { id: true, campaignId: true },
    }),
  ]);

  // The campaign row is gone — it was deleted mid-flight.
  if (!campaign) {
    return {
      intact: false,
      reason: `campaign ${originalCampaignId} was deleted after this publish job was enqueued`,
    };
  }

  // The connected account itself was removed.
  if (!account) {
    return {
      intact: false,
      reason: `connected account ${connectedAccountId} no longer exists`,
    };
  }

  // The account is no longer attached to the post's campaign — it was
  // detached (dissolveCampaign sets campaignId → null) or moved elsewhere.
  if (account.campaignId !== originalCampaignId) {
    return {
      intact: false,
      reason: `connected account ${connectedAccountId} is no longer attached to campaign ${originalCampaignId} (campaign deleted or account reassigned mid-flight)`,
    };
  }

  return { intact: true };
}
