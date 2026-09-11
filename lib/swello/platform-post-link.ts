import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { swelloNativePostIdentity, swelloNativePostUrlAliases } from "./native-post-identity";
import { parseSwelloScheduleAuthorization } from "./authorization";
import { canonicalSwelloRequest } from "./operation-journal";
import { createHash } from "node:crypto";
import { swelloSweepEnabled } from "./config";

const TX = {
  maxWait: 1_000,
  timeout: 3_000,
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
};
/** Compatibility export for existing Instagram callers. */
export function instagramLinkIdentity(raw: string | null): string | null {
  return swelloNativePostIdentity(raw, "INSTAGRAM");
}

/** Why a published post did not get its public PlatformPost link. Silence here
 * is the same failure mode as a silently ignored GET filter: "not linked" and
 * "nothing to link" look identical from outside. NO_PROVIDER_URL and
 * UNRECOGNISED_PROVIDER_URL are the two that ride on an unpromised field — the
 * partner returns `url` as nullable and never promised a canonical public post
 * URL shape per platform. AMBIGUOUS_CANDIDATES is a refusal on purpose: more
 * than one local row carries this identity, and a near match never authorizes
 * picking one (docs/integrations/SWELLO-REMAINING-CUTOVER.md, 2026-09-10). */
export type SwelloLinkRefusal =
  | "OPERATION_MISSING"
  | "NO_CAMPAIGN"
  | "OPERATION_NOT_LINKABLE"
  | "NO_PROVIDER_URL"
  | "UNRECOGNISED_PROVIDER_URL"
  | "AUTHORIZATION_MISMATCH"
  | "TARGET_SET_MISMATCH"
  | "TARGET_NOT_PUBLISHED"
  | "MUTATION_PRESENT"
  | "MAPPING_MISMATCH"
  | "NO_CANDIDATE"
  | "AMBIGUOUS_CANDIDATES"
  | "CANDIDATE_MISMATCH"
  | "TARGET_ALREADY_CLAIMED";

/** Lock order matches publication/cancellation. Only the relation and native
 * target ID are written; even frozen/manual rows retain every measured fact.
 * `onRefusal` is diagnostic only and never changes the decision; it is optional
 * so existing callers keep the same boolean contract. */
export async function linkSwelloPlatformPostInTx(
  tx: Prisma.TransactionClient,
  operationId: string,
  version: number,
  onRefusal?: (reason: SwelloLinkRefusal) => void,
): Promise<boolean> {
  const refuse = (reason: SwelloLinkRefusal): false => {
    onRefusal?.(reason);
    return false;
  };
  const initial = await tx.swelloOperation.findUnique({
    where: { id: operationId },
    include: { scheduledPost: true, accountMapping: true },
  });
  if (!initial) return refuse("OPERATION_MISSING");
  const uid = initial.scheduledPost.userId,
    cid = initial.scheduledPost.campaignId,
    pid = initial.scheduledPostId;
  if (!cid) return refuse("NO_CAMPAIGN");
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
    return refuse("OPERATION_NOT_LINKABLE");
  const platform = initial.accountMapping.platform;
  const code = swelloNativePostIdentity(op.remoteUrl, platform);
  // The provider promises `url` as nullable and never promised its shape.
  if (!code) return refuse(op.remoteUrl ? "UNRECOGNISED_PROVIDER_URL" : "NO_PROVIDER_URL");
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
    return refuse("AUTHORIZATION_MISMATCH");
  const source = stamp.source.targets.find(
    (row) => row.accountMappingId === op.accountMappingId,
  );
  const targets = await tx.postTarget.findMany({
    where: { scheduledPostId: pid },
  });
  if (
    !source ||
    source.platform !== platform ||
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
    return refuse("TARGET_SET_MISMATCH");
  const target = targets.find((t) => t.id === source.targetId);
  if (
    !target ||
    target.status !== "PUBLISHED" ||
    target.providerPostId !== op.remotePostId ||
    target.publishedAt?.getTime() !== op.remotePostedAt.getTime()
  )
    return refuse("TARGET_NOT_PUBLISHED");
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
    return refuse("MUTATION_PRESENT");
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
    return refuse("MAPPING_MISMATCH");
  const urls = swelloNativePostUrlAliases(op.remoteUrl, platform);
  const matches = await tx.platformPost.findMany({
    where: {
      connectedAccountId: source.connectedAccountId,
      platform,
      OR: [{ platformPostId: code }, { permalinkUrl: { in: urls } }],
    },
    take: 2,
    orderBy: { id: "asc" },
  });
  // Never invent a match: zero is "not yet", two is a genuine ambiguity we
  // refuse rather than resolve by proximity.
  if (matches.length !== 1) return refuse(matches.length ? "AMBIGUOUS_CANDIDATES" : "NO_CANDIDATE");
  const id = matches[0].id;
  await tx.$queryRaw`SELECT id FROM "PlatformPost" WHERE id=${id} FOR UPDATE`;
  const row = await tx.platformPost.findUnique({ where: { id } });
  if (
    !row ||
    row.connectedAccountId !== source.connectedAccountId ||
    row.platform !== platform ||
    (row.platformPostId !== code &&
      swelloNativePostIdentity(row.permalinkUrl, platform) !== code) ||
    (row.permalinkUrl && swelloNativePostIdentity(row.permalinkUrl, platform) !== code) ||
    (row.scheduledPostTargetId && row.scheduledPostTargetId !== target.id) ||
    (target.platformPostId && target.platformPostId !== row.platformPostId)
  )
    return refuse("CANDIDATE_MISMATCH");
  const claimed = await tx.platformPost.findUnique({
    where: { scheduledPostTargetId: target.id },
    select: { id: true },
  });
  if (claimed && claimed.id !== id) return refuse("TARGET_ALREADY_CLAIMED");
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
  /** May be async: the gate is `SiteSettings.swelloEnabled`, a database read. */
  shouldContinue: () => boolean | Promise<boolean>;
  limit?: number;
}): Promise<number> {
  // ⛳ ONE ADMIN KILL SWITCH, NOT `SWELLO_STATUS_SYNC_ENABLED` (owner
  // 2026-09-11). Cached read — this reconciler makes no provider request at
  // all, it only links rows the status sweep already observed.
  if (
    !(await swelloSweepEnabled()) ||
    !(await input.shouldContinue()) ||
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
      AND o."remoteUrl" IS NOT NULL AND o."remotePostedAt" IS NOT NULL AND m.platform IN ('INSTAGRAM', 'TIKTOK', 'YOUTUBE')
      AND t.status='PUBLISHED' AND p.id IS NULL AND (o."statusCheckedAt" IS NULL OR o."statusCheckedAt" <= ${now})
    ORDER BY o."statusCheckedAt" ASC NULLS FIRST, o.id ASC LIMIT ${limit}`,
    TX,
  );
  let linked = 0;
  for (const candidate of candidates) {
    if (
      !(await input.shouldContinue()) ||
      !(await swelloSweepEnabled()) ||
      Date.now() >= input.deadline
    )
      break;
    linked += await prisma.$transaction(async (tx) => {
      const link: { refusal: SwelloLinkRefusal | null } = { refusal: null };
      const result = await linkSwelloPlatformPostInTx(
        tx,
        candidate.id,
        candidate.version,
        (reason) => {
          link.refusal = reason;
        },
      );
      // CAS also protects another process's future provider-wide cooldown.
      await tx.swelloOperation.updateMany({
        where: {
          id: candidate.id,
          version: candidate.version,
          OR: [{ statusCheckedAt: null }, { statusCheckedAt: { lte: now } }],
        },
        data: {
          statusCheckedAt: new Date(),
          // A sweep that links nothing must say why, not read as "nothing to do".
          syncReason: result ? "LINK:LINKED" : `LINK:${link.refusal ?? "UNKNOWN"}`,
          version: { increment: 1 },
        },
      });
      return result ? 1 : 0;
    }, TX);
  }
  return linked;
}
