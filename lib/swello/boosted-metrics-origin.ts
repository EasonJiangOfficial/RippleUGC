import type { Prisma } from "@prisma/client";
import { parseSwelloScheduleAuthorization } from "./authorization";
import { swelloNativePostIdentity } from "./native-post-identity";
import { canonicalSwelloRequest } from "./operation-journal";
import { createHash } from "node:crypto";

/** Read-only under the feed writer's campaign/account + PlatformPost locks.
 * Do not acquire publication locks in this opposite ordering. A transport
 * label alone never admits an unrelated native row into the Swello lane. */
export async function isVerifiedSwelloMetricsOriginInTx(
  tx: Prisma.TransactionClient,
  rowId: string,
): Promise<boolean> {
  const row = await tx.platformPost.findUnique({
    where: { id: rowId },
    include: {
      connectedAccount: true,
      scheduledPostTarget: {
        include: {
          scheduledPost: {
            include: {
              campaign: true,
              targets: true,
              swelloOperations: {
                include: {
                  accountMapping: { include: { creatorMapping: true } },
                },
              },
            },
          },
        },
      },
    },
  });
  const target = row?.scheduledPostTarget,
    post = target?.scheduledPost,
    account = row?.connectedAccount;
  if (
    !row ||
    !target ||
    !post ||
    !account ||
    !["INSTAGRAM", "TIKTOK", "YOUTUBE"].includes(row.platform) ||
    target.connectedAccountId !== account.id ||
    target.platformPostId !== row.platformPostId ||
    target.status !== "PUBLISHED" ||
    !post.premiumRail ||
    post.publishTransport !== "SWELLO" ||
    post.publishHandoff ||
    post.publishJobId ||
    post.userId !== account.userId ||
    post.campaignId !== account.campaignId ||
    post.campaign?.userId !== account.userId ||
    account.provider !== "PARTNER" ||
    account.disconnectedAt
  )
    return false;
  if (
    account.platform !== row.platform ||
    ["CANCELLED", "REJECTED"].includes(post.status)
  )
    return false;
  const operations = post.swelloOperations.filter(
    (op) => op.accountMapping.connectedAccountId === account.id,
  );
  const scheduled = operations.filter(
    (op) =>
      op.action === "SCHEDULE" &&
      op.state === "RECEIPT_CONFIRMED" &&
      op.remoteStatus === "posted" &&
      op.remotePostId === target.providerPostId,
  );
  if (
    scheduled.length !== 1 ||
    operations.some(
      (op) =>
        op.action !== "SCHEDULE" &&
        (op.action !== "CANCEL" ||
          !["CANCEL_LOCKED", "CANCEL_UNCHANGED"].includes(op.state)),
    )
  )
    return false;
  const op = scheduled[0],
    mapping = op.accountMapping,
    code = swelloNativePostIdentity(op.remoteUrl, row.platform);
  if (
    !code ||
    (row.platformPostId !== code &&
      swelloNativePostIdentity(row.permalinkUrl, row.platform) !== code) ||
    (row.permalinkUrl && swelloNativePostIdentity(row.permalinkUrl, row.platform) !== code) ||
    mapping.platform !== row.platform ||
    mapping.remoteAccountId !== op.remoteAccountId ||
    mapping.creatorMapping.creatorUserId !== account.userId ||
    mapping.creatorMapping.campaignId !== account.campaignId ||
    account.providerAccountId !== String(op.remoteAccountId) ||
    account.platformUserId !== `partner:swello:${op.remoteAccountId}` ||
    op.remotePostedAt?.getTime() !== target.publishedAt?.getTime()
  )
    return false;
  const stamp = parseSwelloScheduleAuthorization(op.authorizationSnapshot);
  return (
    !!stamp &&
    stamp.source.userId === post.userId &&
    stamp.source.campaignId === post.campaignId &&
    stamp.source.scheduledPostId === post.id &&
    stamp.operationIds.includes(op.id) &&
    stamp.operationHashes[op.id] === op.requestHash &&
    createHash("sha256")
      .update(canonicalSwelloRequest(op.requestBody))
      .digest("hex") === op.requestHash &&
    stamp.source.targets.some(
      (s) =>
        s.targetId === target.id &&
        s.connectedAccountId === account.id &&
        s.accountMappingId === mapping.id &&
        s.remoteAccountId === op.remoteAccountId &&
        s.platform === row.platform,
    ) &&
    post.targets.length === stamp.source.targets.length &&
    post.targets.every((t) =>
      stamp.source.targets.some(
        (s) =>
          s.targetId === t.id && s.connectedAccountId === t.connectedAccountId,
      ),
    )
  );
}
