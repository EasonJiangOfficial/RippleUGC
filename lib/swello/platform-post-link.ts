import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { safeSwelloPostUrl } from "./status-sync";
import { parseSwelloScheduleAuthorization } from "./authorization";
import { canonicalSwelloRequest } from "./operation-journal";
import { createHash } from "node:crypto";

const TX = {
  maxWait: 1_000,
  timeout: 3_000,
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
};
/** Instagram is the only currently authorized scheduling platform. A shortcode
 * is the public-feed identity, not Swello's opaque provider post ID. */
export function instagramLinkIdentity(raw: string | null): string | null {
  const safe = safeSwelloPostUrl(raw, "instagram");
  return safe ? new URL(safe).pathname.split("/")[2] : null;
}

/** Lock order matches publication/cancellation. Only the relation and native
 * target ID are written; even frozen/manual rows retain every measured fact. */
export async function linkSwelloPlatformPostInTx(
  tx: Prisma.TransactionClient,
  operationId: string,
  version: number,
): Promise<boolean> {
  const initial = await tx.swelloOperation.findUnique({
    where: { id: operationId },
    include: { scheduledPost: true, accountMapping: true },
  });
  if (!initial) return false;
  const uid = initial.scheduledPost.userId,
    cid = initial.scheduledPost.campaignId,
    pid = initial.scheduledPostId;
  if (!cid) return false;
  await tx.$queryRaw`SELECT id FROM "User" WHERE id=${uid} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${cid} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${pid} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "PostTarget" WHERE "scheduledPostId"=${pid} ORDER BY id FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE "scheduledPostId"=${pid} ORDER BY id FOR UPDATE`;
  const op = await tx.swelloOperation.findUnique({
    where: { id: operationId },
  });
  const post = await tx.scheduledPost.findUnique({ where: { id: pid } });
  const campaign = await tx.campaign.findUnique({ where: { id: cid } });
  if (
    !op ||
    op.version !== version ||
    op.scheduledPostId !== pid ||
    op.accountMappingId !== initial.accountMappingId ||
    op.action !== "SCHEDULE" ||
    op.state !== "RECEIPT_CONFIRMED" ||
    op.remoteStatus !== "posted" ||
    !op.remotePostedAt ||
    !op.remotePostId ||
    !post ||
    post.userId !== uid ||
    post.campaignId !== cid ||
    campaign?.userId !== uid ||
    post.publishTransport !== "SWELLO" ||
    !post.premiumRail ||
    post.publishHandoff ||
    post.publishJobId ||
    ["CANCELLED", "REJECTED"].includes(post.status)
  )
    return false;
  const code = instagramLinkIdentity(op.remoteUrl);
  if (!code) return false;
  const stamp = parseSwelloScheduleAuthorization(op.authorizationSnapshot);
  if (
    !stamp ||
    stamp.source.userId !== uid ||
    stamp.source.campaignId !== cid ||
    stamp.source.scheduledPostId !== pid ||
    !stamp.operationIds.includes(op.id) ||
    stamp.operationHashes[op.id] !== op.requestHash ||
    createHash("sha256")
      .update(canonicalSwelloRequest(op.requestBody))
      .digest("hex") !== op.requestHash
  )
    return false;
  const source = stamp.source.targets.find(
    (row) => row.accountMappingId === op.accountMappingId,
  );
  const targets = await tx.postTarget.findMany({
    where: { scheduledPostId: pid },
  });
  if (
    !source ||
    source.platform !== "INSTAGRAM" ||
    source.remoteAccountId !== op.remoteAccountId ||
    targets.length !== stamp.source.targets.length ||
    targets.some(
      (t) =>
        !stamp.source.targets.some(
          (s) =>
            s.targetId === t.id &&
            s.connectedAccountId === t.connectedAccountId,
        ),
    )
  )
    return false;
  const target = targets.find((t) => t.id === source.targetId);
  if (
    !target ||
    target.status !== "PUBLISHED" ||
    target.providerPostId !== op.remotePostId ||
    target.publishedAt?.getTime() !== op.remotePostedAt.getTime()
  )
    return false;
  const mutations = await tx.swelloOperation.findMany({
    where: {
      scheduledPostId: pid,
      accountMappingId: op.accountMappingId,
      action: { not: "SCHEDULE" },
    },
  });
  if (
    mutations.some(
      (m) =>
        m.action !== "CANCEL" ||
        !["CANCEL_LOCKED", "CANCEL_UNCHANGED"].includes(m.state),
    )
  )
    return false;
  await tx.$queryRaw`SELECT id FROM "SwelloCreatorMapping" WHERE id=${initial.accountMapping.creatorMappingId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "ConnectedAccount" WHERE id=${source.connectedAccountId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "SwelloAccountMapping" WHERE id=${op.accountMappingId} FOR UPDATE`;
  const mapping = await tx.swelloAccountMapping.findUnique({
    where: { id: op.accountMappingId },
    include: { creatorMapping: true, connectedAccount: true },
  });
  if (
    !mapping ||
    mapping.creatorMappingId !== initial.accountMapping.creatorMappingId ||
    mapping.connectedAccountId !== source.connectedAccountId ||
    mapping.remoteAccountId !== op.remoteAccountId ||
    mapping.platform !== source.platform ||
    mapping.creatorMapping.creatorUserId !== uid ||
    mapping.creatorMapping.campaignId !== cid ||
    mapping.connectedAccount?.userId !== uid ||
    mapping.connectedAccount.disconnectedAt !== null ||
    mapping.connectedAccount.campaignId !== cid ||
    mapping.connectedAccount.platform !== source.platform ||
    mapping.connectedAccount.provider !== "PARTNER" ||
    mapping.connectedAccount.providerAccountId !== String(op.remoteAccountId) ||
    mapping.connectedAccount.platformUserId !==
      `partner:swello:${op.remoteAccountId}`
  )
    return false;
  const urls = ["instagram.com", "www.instagram.com"].flatMap((host) =>
    ["reel", "p", "tv"].flatMap((kind) => [
      `https://${host}/${kind}/${code}`,
      `https://${host}/${kind}/${code}/`,
    ]),
  );
  const matches = await tx.platformPost.findMany({
    where: {
      connectedAccountId: source.connectedAccountId,
      platform: "INSTAGRAM",
      OR: [{ platformPostId: code }, { permalinkUrl: { in: urls } }],
    },
    take: 2,
    orderBy: { id: "asc" },
  });
  if (matches.length !== 1) return false;
  const id = matches[0].id;
  await tx.$queryRaw`SELECT id FROM "PlatformPost" WHERE id=${id} FOR UPDATE`;
  const row = await tx.platformPost.findUnique({ where: { id } });
  if (
    !row ||
    row.connectedAccountId !== source.connectedAccountId ||
    row.platform !== "INSTAGRAM" ||
    (row.platformPostId !== code &&
      instagramLinkIdentity(row.permalinkUrl) !== code) ||
    (row.permalinkUrl && instagramLinkIdentity(row.permalinkUrl) !== code) ||
    (row.scheduledPostTargetId && row.scheduledPostTargetId !== target.id) ||
    (target.platformPostId && target.platformPostId !== row.platformPostId)
  )
    return false;
  const claimed = await tx.platformPost.findUnique({
    where: { scheduledPostTargetId: target.id },
    select: { id: true },
  });
  if (claimed && claimed.id !== id) return false;
  if (row.scheduledPostTargetId !== target.id)
    await tx.platformPost.update({
      where: { id },
      data: { scheduledPostTargetId: target.id },
    });
  if (target.platformPostId !== row.platformPostId)
    await tx.postTarget.update({
      where: { id: target.id },
      data: { platformPostId: row.platformPostId },
    });
  return true;
}

export async function reconcileSwelloPlatformPostLinks(input: {
  deadline: number;
  shouldContinue: () => boolean;
  limit?: number;
}): Promise<number> {
  if (
    process.env.SWELLO_STATUS_SYNC_ENABLED !== "true" ||
    !input.shouldContinue() ||
    Date.now() >= input.deadline
  )
    return 0;
  const limit = input.limit ?? 10;
  if (!Number.isInteger(limit) || limit < 1 || limit > 10)
    throw new Error("Invalid link scan limit");
  const now = new Date();
  const candidates = await prisma.$transaction(
    (tx) => tx.$queryRaw<{ id: string; version: number }[]>`
    SELECT o.id, o.version FROM "SwelloOperation" o
    JOIN "SwelloAccountMapping" m ON m.id=o."accountMappingId"
    JOIN "PostTarget" t ON t."scheduledPostId"=o."scheduledPostId" AND t."connectedAccountId"=m."connectedAccountId"
    LEFT JOIN "PlatformPost" p ON p."scheduledPostTargetId"=t.id
    WHERE o.action='SCHEDULE' AND o.state='RECEIPT_CONFIRMED' AND o."remoteStatus"='posted'
      AND o."remoteUrl" IS NOT NULL AND o."remotePostedAt" IS NOT NULL AND m.platform='INSTAGRAM'
      AND t.status='PUBLISHED' AND p.id IS NULL AND (o."statusCheckedAt" IS NULL OR o."statusCheckedAt" <= ${now})
    ORDER BY o."statusCheckedAt" ASC NULLS FIRST, o.id ASC LIMIT ${limit}`,
    TX,
  );
  let linked = 0;
  for (const candidate of candidates) {
    if (
      !input.shouldContinue() ||
      process.env.SWELLO_STATUS_SYNC_ENABLED !== "true" ||
      Date.now() >= input.deadline
    )
      break;
    linked += await prisma.$transaction(async (tx) => {
      const result = await linkSwelloPlatformPostInTx(
        tx,
        candidate.id,
        candidate.version,
      );
      // CAS also protects another process's future provider-wide cooldown.
      await tx.swelloOperation.updateMany({
        where: {
          id: candidate.id,
          version: candidate.version,
          OR: [{ statusCheckedAt: null }, { statusCheckedAt: { lte: now } }],
        },
        data: { statusCheckedAt: new Date(), version: { increment: 1 } },
      });
      return result ? 1 : 0;
    }, TX);
  }
  return linked;
}
