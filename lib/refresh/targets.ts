/**
 * Refresh system — target + campaign link helpers (#177).
 *
 * CampaignRefreshLink + RefreshTarget are the authoritative inspiration
 * membership model (Phase 5). Legacy InspirationSource is removed.
 */
import { prisma } from "@/lib/prisma";
import type { InspirationOrigin, Platform, Prisma } from "@prisma/client";

export function publicCreatorDedupKey(
  platform: Platform,
  username: string,
): string {
  return `pc:${platform}:${username.toLowerCase()}`;
}

export async function ensurePublicCreatorTarget(
  publicCreatorId: string,
  platform: Platform,
  username: string,
): Promise<string> {
  const dedupKey = publicCreatorDedupKey(platform, username);
  const row = await prisma.refreshTarget.upsert({
    where: { dedupKey },
    create: {
      kind: "PUBLIC_CREATOR",
      dedupKey,
      publicCreatorId,
    },
    // NON-REPOINTING: the lowercased dedupKey is shared by every casing of a
    // handle, and every campaign's links for that handle render through this
    // ONE target. Writing publicCreatorId on the conflict arm would silently
    // move ALL of those links (manual ones included) onto the caller's row
    // and detach the current row's scrape history. An existing target keeps
    // its row — callers ADOPT it as the handle's identity (the sync resolves
    // identities through the target first; see lib/brand-inspiration.ts).
    update: {},
    select: { id: true, publicCreatorId: true },
  });
  // Repair-only write: a PUBLIC_CREATOR target without a row (anomalous —
  // the relation cascades on delete) may adopt the caller's row. This never
  // moves a LIVE pointer, so it cannot repoint existing links' identity.
  if (row.publicCreatorId === null) {
    await prisma.refreshTarget.update({
      where: { dedupKey },
      data: { publicCreatorId },
    });
  }
  return row.id;
}

export async function linkTargetToCampaign(
  campaignId: string,
  targetId: string,
  origin: InspirationOrigin,
): Promise<string> {
  const link = await prisma.campaignRefreshLink.upsert({
    where: { campaignId_targetId: { campaignId, targetId } },
    create: { campaignId, targetId, origin },
    // Origin is CREATE-ONLY for the sync path. A CAMPAIGN (sync-managed) link
    // must NEVER flip an existing row's origin: a manually-added (MANUAL) row
    // that races the sync would otherwise become sync-managed and deletable by
    // a later reconcile. A MANUAL (manual-add) link still writes origin on
    // conflict — upgrading an existing CAMPAIGN row to MANUAL is protective
    // (the user explicitly chose to track that account, so reconcile must
    // leave it alone). `origin` is the only mutable field on the row, so the
    // CAMPAIGN branch's empty update preserves every other field.
    update: origin === "CAMPAIGN" ? {} : { origin },
    select: { id: true },
  });
  return link.id;
}

/** Link a public creator to a campaign via RefreshTarget tables. */
export async function linkPublicCreatorToCampaign(input: {
  campaignId: string;
  publicCreatorId: string;
  platform: Platform;
  username: string;
  origin: InspirationOrigin;
}): Promise<string> {
  const targetId = await ensurePublicCreatorTarget(
    input.publicCreatorId,
    input.platform,
    input.username,
  );
  return linkTargetToCampaign(input.campaignId, targetId, input.origin);
}

/** @deprecated Use linkPublicCreatorToCampaign — kept for test imports during transition. */
export const dualWriteInspirationSourceLink = linkPublicCreatorToCampaign;

export async function findCampaignLinkByPublicCreator(
  campaignId: string,
  publicCreatorId: string,
): Promise<{ id: string } | null> {
  return prisma.campaignRefreshLink.findFirst({
    where: {
      campaignId,
      target: { publicCreatorId },
    },
    select: { id: true },
  });
}

/** Remove the campaign link for a public creator (target row retained). */
export async function unlinkPublicCreatorFromCampaign(
  campaignId: string,
  publicCreatorId: string,
): Promise<void> {
  try {
    const target = await prisma.refreshTarget.findFirst({
      where: { publicCreatorId },
      select: { id: true },
    });
    if (!target) return;
    await prisma.campaignRefreshLink.deleteMany({
      where: { campaignId, targetId: target.id },
    });
  } catch (err) {
    console.error("[refresh/targets] unlinkPublicCreatorFromCampaign failed:", err);
  }
}

export async function deleteCampaignRefreshLinks(
  where: Prisma.CampaignRefreshLinkWhereInput,
  tx?: Prisma.TransactionClient,
): Promise<number> {
  const client = tx ?? prisma;
  const res = await client.campaignRefreshLink.deleteMany({ where });
  return res.count;
}

export function connectedAccountDedupKey(connectedAccountId: string): string {
  return `ca:${connectedAccountId}`;
}

export async function ensureConnectedAccountTarget(
  connectedAccountId: string,
): Promise<string> {
  const dedupKey = connectedAccountDedupKey(connectedAccountId);
  const row = await prisma.refreshTarget.upsert({
    where: { dedupKey },
    create: {
      kind: "CONNECTED_ACCOUNT",
      dedupKey,
      connectedAccountId,
    },
    update: { connectedAccountId },
    select: { id: true },
  });
  return row.id;
}

export const DEFAULT_REFRESH_TAG_NAMES = {
  COMPETITORS: "Competitors",
  BRAND_CREATORS: "Brand creators",
  MY_ACCOUNTS: "My accounts",
} as const;

export async function ensureRefreshTag(
  userId: string,
  name: string,
): Promise<string> {
  const row = await prisma.refreshTag.upsert({
    where: { userId_name: { userId, name } },
    create: { userId, name },
    update: {},
    select: { id: true },
  });
  return row.id;
}

export async function assignTagToTarget(
  tagId: string,
  targetId: string,
): Promise<void> {
  await prisma.refreshTagOnTarget.upsert({
    where: { tagId_targetId: { tagId, targetId } },
    create: { tagId, targetId },
    update: {},
  });
}

export function tagNameForOrigin(origin: InspirationOrigin): string {
  return origin === "MANUAL"
    ? DEFAULT_REFRESH_TAG_NAMES.COMPETITORS
    : DEFAULT_REFRESH_TAG_NAMES.BRAND_CREATORS;
}
