import type { Prisma } from "@prisma/client";

/** Current Swello importer owns a separate immutable identity namespace.
 * Ordinary OAuth/manual handle rows do not query Swello's additive tables. */
export async function canRebindSwelloAccount(tx: Prisma.TransactionClient, input: {
  accountId: string; platformUserId: string; creatorUserId: string; campaignId: string; platform: string;
}): Promise<boolean> {
  if (!input.platformUserId.startsWith("partner:swello:")) return true;
  const first = await tx.swelloAccountMapping.findUnique({ where: { connectedAccountId: input.accountId } });
  if (!first) return false;
  // Same child-row order as operation journal and account import. No HTTP.
  await tx.$queryRaw`SELECT id FROM "SwelloCreatorMapping" WHERE id=${first.creatorMappingId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "ConnectedAccount" WHERE id=${input.accountId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "SwelloAccountMapping" WHERE id=${first.id} FOR UPDATE`;
  const mapping = await tx.swelloAccountMapping.findUnique({ where: { connectedAccountId: input.accountId }, include: { creatorMapping: true } });
  if (!mapping || mapping.id !== first.id || mapping.creatorMappingId !== first.creatorMappingId || mapping.platform !== input.platform || input.platformUserId !== `partner:swello:${mapping.remoteAccountId}` || mapping.creatorMapping.revokedAt || mapping.creatorMapping.creatorUserId !== input.creatorUserId || mapping.creatorMapping.campaignId !== input.campaignId) return false;
  return (await tx.connectedAccount.count({ where: { id: input.accountId, userId: input.creatorUserId, platformUserId: input.platformUserId, provider: "PARTNER", accessToken: "", providerAccountId: String(mapping.remoteAccountId), disconnectedAt: null } })) === 1;
}
