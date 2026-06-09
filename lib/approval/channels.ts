/**
 * Per-creator approval channel data layer (R1).
 *
 * Pure-ish helpers the brand-only channel-mapping route uses to read the
 * brand's creator roster and upsert/remove a creator → channel mapping. All
 * IDOR enforcement lives at the route (which verifies the CampaignMessaging
 * belongs to the caller's brand before calling these); these helpers assume the
 * caller has already authorized the (brand, messaging) pair.
 *
 * The mapping is keyed `(campaignMessagingId, creatorUserId)` — a creator's
 * post is only ever routed to the channel under their own row, never another
 * creator's (see lib/messaging.notifyApprovalRequest → resolveCreatorChannelId).
 */
import { prisma } from "@/lib/prisma";

/**
 * The brand's creator roster: every creator who is a member of the brand. This
 * is the set the brand can map to channels. (BrandMembership is the accepted
 * brand↔creator relationship.)
 */
export async function listBrandCreators(
  brandId: string,
): Promise<Array<{ id: string; name: string | null; email: string }>> {
  const memberships = await prisma.brandMembership.findMany({
    where: { brandId },
    select: {
      creator: { select: { id: true, name: true, email: true } },
    },
  });
  return memberships.map((m) => m.creator);
}

/**
 * Verify a CampaignMessaging connection belongs to the given brand. Returns the
 * connection id when owned, else null. The route uses this as the IDOR gate
 * before any read/write of a creator-channel mapping under it.
 */
export async function getOwnedMessagingId(
  campaignMessagingId: string,
  brandId: string,
): Promise<string | null> {
  const row = await prisma.campaignMessaging.findFirst({
    where: {
      id: campaignMessagingId,
      // The connection hangs off the brand's master campaign (userId == brandId).
      campaign: { brandId, userId: brandId },
    },
    select: { id: true },
  });
  return row?.id ?? null;
}

/**
 * Verify a creator is in the brand's roster. Prevents mapping an arbitrary
 * userId (which would let a brand point a non-member's would-be posts at a
 * channel, or probe user existence).
 */
export async function isBrandCreator(
  brandId: string,
  creatorUserId: string,
): Promise<boolean> {
  const membership = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId, creatorId: creatorUserId } },
    select: { id: true },
  });
  return !!membership;
}

/** Upsert a creator → channel mapping under an owned messaging connection. */
export async function upsertCreatorChannel(params: {
  campaignMessagingId: string;
  creatorUserId: string;
  channelId: string;
  channelName?: string | null;
}): Promise<void> {
  const { campaignMessagingId, creatorUserId, channelId, channelName } = params;
  await prisma.creatorApprovalChannel.upsert({
    where: {
      campaignMessagingId_creatorUserId: {
        campaignMessagingId,
        creatorUserId,
      },
    },
    create: {
      campaignMessagingId,
      creatorUserId,
      channelId,
      channelName: channelName ?? null,
    },
    update: {
      channelId,
      channelName: channelName ?? null,
    },
  });
}

/** Remove a creator → channel mapping (creator falls back to default/on-site). */
export async function removeCreatorChannel(params: {
  campaignMessagingId: string;
  creatorUserId: string;
}): Promise<void> {
  await prisma.creatorApprovalChannel
    .delete({
      where: {
        campaignMessagingId_creatorUserId: {
          campaignMessagingId: params.campaignMessagingId,
          creatorUserId: params.creatorUserId,
        },
      },
    })
    .catch(() => {
      // Idempotent: deleting a non-existent mapping is a no-op.
    });
}

/** List the current creator → channel mappings under an owned connection. */
export async function listCreatorChannels(
  campaignMessagingId: string,
): Promise<
  Array<{ creatorUserId: string; channelId: string; channelName: string | null }>
> {
  const rows = await prisma.creatorApprovalChannel.findMany({
    where: { campaignMessagingId },
    select: { creatorUserId: true, channelId: true, channelName: true },
  });
  return rows;
}
