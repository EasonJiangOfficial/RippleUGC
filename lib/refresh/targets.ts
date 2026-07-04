/**
 * Refresh system Phase 1 — dual-write helpers.
 *
 * Mirrors InspirationSource writes into CampaignRefreshLink + RefreshTarget
 * without changing read paths (InspirationSource remains authoritative until
 * Phase 3). All exports are best-effort — failures log and never block callers.
 */
import { prisma } from "@/lib/prisma";
import type { InspirationOrigin, Platform } from "@prisma/client";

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
    update: { publicCreatorId },
    select: { id: true },
  });
  return row.id;
}

export async function linkTargetToCampaign(
  campaignId: string,
  targetId: string,
  origin: InspirationOrigin,
): Promise<void> {
  await prisma.campaignRefreshLink.upsert({
    where: { campaignId_targetId: { campaignId, targetId } },
    create: { campaignId, targetId, origin },
    update: { origin },
  });
}

/** Dual-write an inspiration-source link into the refresh target tables. */
export async function dualWriteInspirationSourceLink(input: {
  campaignId: string;
  publicCreatorId: string;
  platform: Platform;
  username: string;
  origin: InspirationOrigin;
}): Promise<void> {
  try {
    const targetId = await ensurePublicCreatorTarget(
      input.publicCreatorId,
      input.platform,
      input.username,
    );
    await linkTargetToCampaign(input.campaignId, targetId, input.origin);
  } catch (err) {
    console.error("[refresh/targets] dualWriteInspirationSourceLink failed:", err);
  }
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
