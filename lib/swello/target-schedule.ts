import { prisma } from "@/lib/prisma";
import { parseSwelloScheduleAuthorization } from "./authorization";

type VisiblePost = {
  id: string; userId: string; campaignId: string | null; publishTransport?: string | null;
  /** Creator reads pass the already tenant-filtered target accounts. */
  visibleAccountIds?: readonly string[];
};
export type SwelloTargetTimes = Map<string, Map<string, string>>;

/** Read only after the caller's post/role scope. Recheck current ownership and
 * target membership in the same DB query; never serialize journal rows. */
export async function loadSwelloTargetTimes(posts: readonly VisiblePost[]): Promise<SwelloTargetTimes> {
  const scopes = posts.filter(p => p.publishTransport === "SWELLO" && p.campaignId && p.visibleAccountIds?.length !== 0);
  const result: SwelloTargetTimes = new Map();
  if (!scopes.length) return result;
  const rows = await prisma.swelloOperation.findMany({
    where: {
      action: "SCHEDULE", state: { in: ["RECEIPT_PENDING", "RECEIPT_CONFIRMED"] },
      remoteScheduledFor: { not: null },
      OR: scopes.map(p => ({
        scheduledPostId: p.id,
        scheduledPost: { userId: p.userId, campaignId: p.campaignId, publishTransport: "SWELLO" },
        accountMapping: {
          ...(p.visibleAccountIds ? { connectedAccountId: { in: [...p.visibleAccountIds] } } : {}),
          creatorMapping: { creatorUserId: p.userId, campaignId: p.campaignId! },
          connectedAccount: { userId: p.userId, campaignId: p.campaignId, scheduledPosts: { some: { scheduledPostId: p.id } } },
        },
      })),
    },
    select: {
      id: true, revision: true, requestHash: true, authorizationSnapshot: true, remoteAccountId: true,
      scheduledPostId: true, remoteScheduledFor: true,
      accountMapping: { select: { id: true, remoteAccountId: true, connectedAccountId: true, connectedAccount: { select: { scheduledPosts: { where: { scheduledPostId: { in: scopes.map(p => p.id) } }, select: { id: true, scheduledPostId: true } } } } } },
    },
    orderBy: [{ revision: "desc" }, { createdAt: "desc" }, { id: "desc" }],
  });
  for (const row of rows) {
    const accountId = row.accountMapping.connectedAccountId;
    if (!accountId || !row.remoteScheduledFor) continue;
    const scope = scopes.find(p => p.id === row.scheduledPostId);
    const stamp = parseSwelloScheduleAuthorization(row.authorizationSnapshot);
    if (!scope || !stamp || stamp.revision !== row.revision || stamp.operationHashes[row.id] !== row.requestHash ||
        stamp.source.userId !== scope.userId || stamp.source.campaignId !== scope.campaignId ||
        stamp.source.scheduledPostId !== row.scheduledPostId || row.remoteAccountId !== row.accountMapping.remoteAccountId ||
        !Array.isArray(stamp.source.targets) || !stamp.source.targets.some(target =>
          target && typeof target === "object" &&
          target.accountMappingId === row.accountMapping.id && target.remoteAccountId === row.remoteAccountId &&
          target.connectedAccountId === accountId && row.accountMapping.connectedAccount?.scheduledPosts.some(current =>
            current.scheduledPostId === row.scheduledPostId && current.id === target.targetId))) continue;
    const times = result.get(row.scheduledPostId) ?? new Map<string, string>();
    if (!times.has(accountId)) times.set(accountId, row.remoteScheduledFor.toISOString());
    result.set(row.scheduledPostId, times);
  }
  return result;
}

/** Restricted viewers receive times only, never account identity. */
export function providerTimesForPost(times: SwelloTargetTimes, postId: string): string[] {
  return [...new Set(times.get(postId)?.values() ?? [])].sort();
}
