import type { Platform } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { hasApiRail } from "@/lib/connected-account/rails";

export type AnalyticsLinkRefusal =
  | "TARGET_UNAVAILABLE" | "SOURCE_UNAVAILABLE" | "OWNER_MISMATCH"
  | "PLATFORM_MISMATCH" | "FACEBOOK_NOT_LINKED";

export class AnalyticsLinkError extends Error {
  constructor(readonly reason: AnalyticsLinkRefusal, message: string) { super(message); }
}

export async function verifyAnalyticsAccountLink(input: {
  targetAccountId: string; sourceAccountId: string; metricPlatform: Platform; adminUserId: string;
}) {
  return prisma.$transaction(async (tx) => {
    const preliminary = await tx.connectedAccount.findUnique({ where: { id: input.targetAccountId }, select: { campaignId: true } });
    if (!preliminary?.campaignId) throw new AnalyticsLinkError("TARGET_UNAVAILABLE", "Choose a live partner account on a live Boosted campaign.");
    // Same lock order as metrics persistence: campaign, then account ids.
    await tx.$queryRaw`SELECT "id" FROM "Campaign" WHERE "id" = ${preliminary.campaignId} FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "ConnectedAccount" WHERE "id" IN (${input.targetAccountId}, ${input.sourceAccountId}) ORDER BY "id" FOR UPDATE`;
    const [target, source] = await Promise.all([
      tx.connectedAccount.findUnique({ where: { id: input.targetAccountId }, include: {
        campaign: { select: { id: true, fulfilment: true, archivedAt: true } },
        swelloAccountMapping: { select: { facebookLinked: true } },
      } }),
      tx.connectedAccount.findUnique({ where: { id: input.sourceAccountId } }),
    ]);
    if (!target || target.campaignId !== preliminary.campaignId || target.provider !== "PARTNER" || target.disconnectedAt || !target.campaignId ||
        target.campaign?.fulfilment !== "BOOSTED" || target.campaign.archivedAt) {
      throw new AnalyticsLinkError("TARGET_UNAVAILABLE", "Choose a live partner account on a live Boosted campaign.");
    }
    if (!source || source.provider !== "POST_FOR_ME" || !source.providerAccountId || source.disconnectedAt || !hasApiRail(source)) {
      throw new AnalyticsLinkError("SOURCE_UNAVAILABLE", "Choose a live Post for Me account with a credential.");
    }
    if (source.userId !== target.userId) throw new AnalyticsLinkError("OWNER_MISMATCH", "The source and target must belong to the same creator.");
    if (source.platform !== input.metricPlatform || (input.metricPlatform !== "FACEBOOK" && target.platform !== input.metricPlatform)) {
      throw new AnalyticsLinkError("PLATFORM_MISMATCH", "The source must match the metrics platform.");
    }
    if (input.metricPlatform === "FACEBOOK" && (target.platform !== "INSTAGRAM" || target.swelloAccountMapping?.facebookLinked !== true)) {
      throw new AnalyticsLinkError("FACEBOOK_NOT_LINKED", "Facebook metrics require the Instagram partner target's confirmed Facebook mapping.");
    }
    return tx.analyticsAccountLink.upsert({
      where: { targetAccountId_metricPlatform: { targetAccountId: target.id, metricPlatform: input.metricPlatform } },
      create: { targetAccountId: target.id, sourceAccountId: source.id, metricPlatform: input.metricPlatform, verifiedByUserId: input.adminUserId },
      update: { sourceAccountId: source.id, verifiedByUserId: input.adminUserId, verifiedAt: new Date(), revokedAt: null, revokedByUserId: null },
    });
  }, { isolationLevel: "Serializable" });
}

export async function revokeAnalyticsAccountLink(input: { targetAccountId: string; metricPlatform: Platform; adminUserId: string }) {
  return prisma.analyticsAccountLink.updateMany({
    where: { targetAccountId: input.targetAccountId, metricPlatform: input.metricPlatform, revokedAt: null },
    data: { revokedAt: new Date(), revokedByUserId: input.adminUserId },
  });
}

export async function listAnalyticsAccountLinks(targetAccountIds: string[]) {
  if (!targetAccountIds.length) return [];
  if (!prisma.analyticsAccountLink) return [];
  const rows = await prisma.analyticsAccountLink.findMany({
    where: { targetAccountId: { in: targetAccountIds } },
    include: {
      sourceAccount: { select: { id: true, userId: true, username: true, platform: true, provider: true, providerAccountId: true, accessToken: true, disconnectedAt: true } },
      targetAccount: { select: {
        userId: true,
        platform: true,
        provider: true,
        disconnectedAt: true,
        campaign: { select: { fulfilment: true, archivedAt: true } },
        swelloAccountMapping: { select: { facebookLinked: true } },
      } },
      verifier: { select: { id: true, email: true } },
    },
    orderBy: [{ targetAccountId: "asc" }, { metricPlatform: "asc" }],
  });
  return rows.map(row => {
    const valid = !row.revokedAt && row.targetAccount.provider === "PARTNER" && !row.targetAccount.disconnectedAt && row.targetAccount.campaign?.fulfilment === "BOOSTED" && !row.targetAccount.campaign.archivedAt && row.sourceAccount.userId === row.targetAccount.userId && row.sourceAccount.provider === "POST_FOR_ME" && !!row.sourceAccount.providerAccountId && !row.sourceAccount.disconnectedAt && hasApiRail(row.sourceAccount) && row.sourceAccount.platform === row.metricPlatform && (row.metricPlatform !== "FACEBOOK" ? row.targetAccount.platform === row.metricPlatform : row.targetAccount.platform === "INSTAGRAM" && row.targetAccount.swelloAccountMapping?.facebookLinked === true);
    const { accessToken: _credential, providerAccountId: _providerId, provider: _provider, userId: _owner, ...safeSource } = row.sourceAccount;
    const { targetAccount: _targetValidationOnly, ...safeRow } = row;
    return { ...safeRow, sourceAccount: safeSource, valid, invalidReason: valid ? null : row.revokedAt ? "REVOKED" : "STALE" };
  });
}
