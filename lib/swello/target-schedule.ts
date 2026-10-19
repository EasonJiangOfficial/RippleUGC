import { prisma } from "@/lib/prisma";
import { parseSwelloScheduleAuthorization } from "./authorization";
import { safeSwelloPostUrl } from "./status-sync";
import { readConfirmationWarningCodes } from "./confirmation-warning-codes";
import { swelloScheduleDispatchConfig } from "./config";
import { canonicalSwelloRequest } from "./operation-journal";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { SNAPCHAT_NOT_LANDED, SNAPCHAT_NOT_LANDED_COPY, SNAPCHAT_NOT_LANDED_PLAIN_COPY } from "./snapchat-not-landed";

type VisiblePost = {
  id: string; userId: string; campaignId: string | null; publishTransport?: string | null;
  /** Creator reads pass the already tenant-filtered target accounts. */
  visibleAccountIds?: readonly string[];
};
export type SwelloTargetTimes = Map<string, Map<string, string>>;
export type SwelloSubmissionState = "PENDING" | "UNCONFIRMED" | "CONFIRMATION_REQUIRED" | "REFUSED" | "PENDING_CONFIRMATION" | "ACCEPTED";
const SUBMISSION_STATES: Record<string, SwelloSubmissionState> = {
  INTENT: "PENDING", ATTEMPTING: "PENDING", UNKNOWN: "UNCONFIRMED", CONFIRMATION_REQUIRED: "CONFIRMATION_REQUIRED",
  REFUSED: "REFUSED", RECEIPT_PENDING: "PENDING_CONFIRMATION", RECEIPT_CONFIRMED: "ACCEPTED",
};
export type SwelloTargetDetail = {
  submissionStatus: SwelloSubmissionState | null;
  confirmationWarningCodes: string[] | null;
  confirmationAction: { operationId: string; expectedVersion: number } | null;
  remoteScheduledFor: string | null;
  providerStatus: string | null;
  providerPermalink: string | null;
  providerPostedAt: string | null;
  providerObservedAt: string | null;
  /** Ripple's own settlement sentence for this target (a Snapchat post that
   * never landed), else null. */
  providerNote?: string | null;
  /** Snapchat only: this account's share is already back on the ledger. */
  shareRefunded?: boolean;
};

/** Read only after the caller's post/role scope. Recheck current ownership and
 * target membership in the same DB query; never serialize journal rows. */
export async function loadSwelloTargetDetails(posts: readonly VisiblePost[], requesterUserId?: string): Promise<Map<string, Map<string, SwelloTargetDetail>>> {
  const scopes = posts.filter(p => p.publishTransport === "SWELLO" && p.campaignId && p.visibleAccountIds?.length !== 0);
  const result = new Map<string, Map<string, SwelloTargetDetail>>();
  if (!scopes.length) return result;
  const rows = await prisma.swelloOperation.findMany({
    where: {
      action: "SCHEDULE", state: { in: Object.keys(SUBMISSION_STATES) },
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
      id: true, state: true, revision: true, requestHash: true, authorizationSnapshot: true, remoteAccountId: true, remotePostId: true, remoteContentId: true,
      attemptToken: true, version: true, confirmationWarningEvidence: true,
      confirmationAttempt: { select: { id: true } },
      scheduledPostId: true, remoteScheduledFor: true, remoteStatus: true, refusalCode: true, remoteUrl: true, remotePostedAt: true, remoteObservedAt: true,
      accountMapping: { select: { id: true, platform: true, remoteAccountId: true, connectedAccountId: true, connectedAccount: { select: { platform: true, provider: true, providerAccountId: true, platformUserId: true, scheduledPosts: { where: { scheduledPostId: { in: scopes.map(p => p.id) } }, select: { id: true, scheduledPostId: true, status: true, publishedAt: true, providerPostId: true } } } } } },
    },
    orderBy: [{ revision: "desc" }, { createdAt: "desc" }, { id: "desc" }],
  });
  const edits = rows.length ? await prisma.swelloOperation.findMany({
    where: { action: "PATCH", state: "RECEIPT_CONFIRMED", receiptConfirmedAt: { not: null }, remoteScheduledFor: { not: null }, scheduledPostId: { in: rows.map(row => row.scheduledPostId) } },
    select: { action: true, scheduledPostId: true, accountMappingId: true, remoteAccountId: true, remoteContentId: true, remotePostId: true, requestBody: true, requestHash: true, remoteScheduledFor: true, revision: true },
    orderBy: [{ revision: "desc" }, { id: "desc" }],
  }) : [];
  // Snapchat rows only (owner 2026-10-19): whose share came back, under the key
  // every share refund uses (lib/swello/snapchat-not-landed.ts).
  const snapchatIds = rows.filter(row => row.accountMapping.platform === "SNAPCHAT").map(row => `swello:share:${row.id}`);
  const refunded = new Set(snapchatIds.length ? (await prisma.creditLedgerEntry.findMany({ where: { idempotencyKey: { in: snapchatIds } }, select: { idempotencyKey: true } })).map(entry => entry.idempotencyKey) : []);
  const seen = new Set<string>();
  for (const row of rows) {
    const accountId = row.accountMapping.connectedAccountId;
    if (!accountId) continue;
    const scope = scopes.find(p => p.id === row.scheduledPostId);
    if (!scope || (scope.visibleAccountIds && !scope.visibleAccountIds.includes(accountId))) continue;
    const key = `${row.scheduledPostId}\0${accountId}`;
    if (seen.has(key)) continue;
    // A newer unresolved or invalid revision must never expose an old receipt.
    seen.add(key);
    const stamp = parseSwelloScheduleAuthorization(row.authorizationSnapshot);
    if (!scope || !stamp || stamp.revision !== row.revision || stamp.operationHashes[row.id] !== row.requestHash ||
        stamp.source.userId !== scope.userId || stamp.source.campaignId !== scope.campaignId ||
        stamp.source.scheduledPostId !== row.scheduledPostId || row.remoteAccountId !== row.accountMapping.remoteAccountId ||
        !Array.isArray(stamp.source.targets) || !stamp.source.targets.some(target =>
          target && typeof target === "object" &&
          target.accountMappingId === row.accountMapping.id && target.remoteAccountId === row.remoteAccountId &&
          target.connectedAccountId === accountId && row.accountMapping.connectedAccount?.scheduledPosts.some(current =>
            current.scheduledPostId === row.scheduledPostId && current.id === target.targetId))) continue;
    const binding = stamp.source.targets.find(target => target?.accountMappingId === row.accountMapping.id && target.connectedAccountId === accountId);
    const account = row.accountMapping.connectedAccount;
    if (!binding || !account || binding.platform !== row.accountMapping.platform || account.platform !== binding.platform ||
        account.provider !== "PARTNER" || account.providerAccountId !== String(row.remoteAccountId) || account.platformUserId !== `partner:swello:${row.remoteAccountId}`) continue;
    const target = account.scheduledPosts.find(target => target.id === binding.targetId && target.scheduledPostId === row.scheduledPostId)!;
    const receipt = row.state === "RECEIPT_PENDING" || row.state === "RECEIPT_CONFIRMED";
    const confirmedEdit = edits.find(edit => {
      if (edit.action !== "PATCH" || edit.scheduledPostId !== row.scheduledPostId || edit.accountMappingId !== row.accountMapping.id || edit.remoteAccountId !== row.remoteAccountId || edit.remoteContentId !== row.remoteContentId || edit.remotePostId !== row.remotePostId) return false;
      try { return (edit.requestBody as Prisma.JsonObject).scheduleOperationId === row.id && createHash("sha256").update(canonicalSwelloRequest(edit.requestBody)).digest("hex") === edit.requestHash; } catch { return false; }
    });
    let status = row.state === "RECEIPT_CONFIRMED" && row.remoteObservedAt && Number.isFinite(row.remoteObservedAt.getTime()) &&
      ["scheduled", "queued", "assigned", "in progress", "posted", "failed", "cancelled"].includes(row.remoteStatus ?? "") ? row.remoteStatus : null;
    if (target.providerPostId && target.providerPostId !== row.remotePostId) status = null;
    if (target.status === "CANCELLED" || (target.status === "FAILED" && status !== "failed") || (target.status === "PUBLISHED" && status !== "posted")) status = null;
    if (status === "posted" && (target.status !== "PUBLISHED" || !row.remotePostedAt || !target.publishedAt ||
        row.remotePostedAt.getTime() !== target.publishedAt.getTime() || row.remotePostedAt > row.remoteObservedAt! ||
        !row.remotePostId || target.providerPostId !== row.remotePostId)) status = null;
    const times = result.get(row.scheduledPostId) ?? new Map<string, SwelloTargetDetail>();
    const submissionStatus = ["CANCELLED", "FAILED", "PUBLISHED"].includes(target.status) || (target.providerPostId && target.providerPostId !== row.remotePostId) ? null : SUBMISSION_STATES[row.state] ?? null;
    const warningCodes = submissionStatus === "CONFIRMATION_REQUIRED" ? readConfirmationWarningCodes(row.confirmationWarningEvidence, row) : null;
    if (!times.has(accountId)) times.set(accountId, {
      submissionStatus,
      confirmationWarningCodes: warningCodes,
      confirmationAction: requesterUserId === scope.userId && warningCodes && row.confirmationAttempt === null && swelloScheduleDispatchConfig() ? { operationId: row.id, expectedVersion: row.version } : null,
      remoteScheduledFor: receipt ? (confirmedEdit?.remoteScheduledFor ?? row.remoteScheduledFor)?.toISOString() ?? null : null,
      providerStatus: status,
      providerPermalink: status === "posted" ? safeSwelloPostUrl(row.remoteUrl, binding.platform.toLowerCase()) : null,
      providerPostedAt: status === "posted" ? row.remotePostedAt!.toISOString() : null,
      providerObservedAt: status ? row.remoteObservedAt!.toISOString() : null,
      ...(binding.platform === "SNAPCHAT" ? {
        // "The credits are back" only when the ledger says so (an exempt or
        // unfunded post held nothing; the activity log has the full reason).
        providerNote: target.status === "FAILED" && row.refusalCode === SNAPCHAT_NOT_LANDED ? (refunded.has(`swello:share:${row.id}`) ? SNAPCHAT_NOT_LANDED_COPY : SNAPCHAT_NOT_LANDED_PLAIN_COPY) : null,
        shareRefunded: refunded.has(`swello:share:${row.id}`),
      } : {}),
    });
    result.set(row.scheduledPostId, times);
  }
  return result;
}

/** Existing restricted consumers keep a time-only shape, without links/handles. */
export async function loadSwelloTargetTimes(posts: readonly VisiblePost[]): Promise<SwelloTargetTimes> {
  const details = await loadSwelloTargetDetails(posts);
  const result: SwelloTargetTimes = new Map();
  for (const [postId, targets] of details) for (const [accountId, detail] of targets) {
    if (!detail.remoteScheduledFor) continue;
    const times = result.get(postId) ?? new Map<string, string>();
    times.set(accountId, detail.remoteScheduledFor); result.set(postId, times);
  }
  return result;
}

/** Restricted viewers receive times only, never account identity. */
export function providerTimesForPost(times: SwelloTargetTimes, postId: string): string[] {
  return [...new Set(times.get(postId)?.values() ?? [])].sort();
}
