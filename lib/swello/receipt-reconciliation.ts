import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { SwelloClient } from "./client";
import { swelloConfig, type SwelloConfig } from "./config";
import { confirmSwelloScheduleReceiptInTx, lockSwelloOperationScopeInTx, SwelloJournalRefusal } from "./operation-journal";
import { reconcileRemoteSwelloEdit } from "./remote-edit";
import { refundOwedFacebookCrossposts } from "./remote-cancellation";
import { reconcileUnknownSwelloSchedules, swelloFeedSince } from "./unknown-schedule-reconciliation";
import { swelloReferenceAgrees, type SwelloPost } from "./types";

const txOptions = { maxWait: 1_000, timeout: 3_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted };
const DEFAULT_BUDGET = { maxOperations: 10, maxRequests: 6, maxDurationMs: 30_000 };

/** GET-only reconciliation for a schedule whose successful response ALREADY
 * supplied stable remote IDs. Unknown commits without those IDs are untouched.
 * Confirmation means accepted by the provider, never published/paid/refunded.
 * ONE since-bounded feed (since = a day before the oldest attempt) serves the
 * whole batch; each row is parsed on its own, so one malformed or foreign row
 * never voids the page (B4). A row is matched by its globally unique post ID
 * plus content and platform identity; an optional account ID must not
 * contradict the receipt. */
export async function reconcileObservedSwelloReceipts(config: SwelloConfig, budget = DEFAULT_BUDGET, control: { shouldContinue?: () => boolean } = {}) {
  if (!Number.isInteger(budget.maxOperations) || budget.maxOperations < 1 || budget.maxOperations > 10 || !Number.isInteger(budget.maxRequests) || budget.maxRequests < 1 || budget.maxRequests > 6 || !Number.isInteger(budget.maxDurationMs) || budget.maxDurationMs < 1 || budget.maxDurationMs > 30_000) throw new Error("Invalid receipt reconciliation budget");
  const deadline = Date.now() + budget.maxDurationMs;
  const canContinue = () => Date.now() < deadline && control.shouldContinue?.() !== false;
  const candidates = await prisma.$transaction(tx => tx.swelloOperation.findMany({
    where: { action: "SCHEDULE", state: "RECEIPT_PENDING", firstAttemptAt: { not: null }, remoteContentId: { not: null }, remotePostId: { not: null } },
    select: { id: true, version: true, scheduledPostId: true, accountMappingId: true, clientReference: true, remoteAccountId: true, remoteContentId: true, remotePostId: true, firstAttemptAt: true, scheduledPost: { select: { userId: true } }, accountMapping: { select: { platform: true } } },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }], take: budget.maxOperations + 1,
  }), txOptions);
  const result = { checked: 0, confirmed: 0, pending: 0, stale: 0, requests: 0, skippedRows: 0, capped: candidates.length > budget.maxOperations };
  const batch = candidates.slice(0, budget.maxOperations);
  const found = new Map<string, SwelloPost>(), conflicting = new Set<string>();
  if (batch.length && canContinue()) {
    const since = swelloFeedSince(batch.map(op => op.firstAttemptAt), new Date());
    const cursors = new Set<string>();
    let cursor: string | undefined;
    while (canContinue() && result.requests < budget.maxRequests) {
      const client = new SwelloClient({ ...config, timeoutMs: Math.max(1, Math.min(5_000, deadline - Date.now())) });
      result.requests++;
      const page = await client.postsPage({ status: "all", since, limit: 500, ...(cursor ? { cursor } : {}) });
      result.skippedRows += page.skipped;
      for (const post of page.rows) {
        const operation = batch.find(op => op.remotePostId === post.id);
        if (!operation) continue; // a foreign row says nothing about ours
        const identical = (post.account_id === undefined || post.account_id === operation.remoteAccountId) && post.content_id === operation.remoteContentId && post.platform === operation.accountMapping.platform.toLowerCase() && swelloReferenceAgrees(post.client_reference, operation.clientReference);
        if (!identical || found.has(post.id)) conflicting.add(post.id); else found.set(post.id, post);
      }
      // IDs are globally unique by contract: stop once every receipt is seen.
      if (!page.hasMore || batch.every(op => found.has(op.remotePostId!) || conflicting.has(op.remotePostId!))) break;
      if (!page.nextCursor || cursors.has(page.nextCursor)) break;
      cursors.add(page.nextCursor); cursor = page.nextCursor;
      if (result.requests >= budget.maxRequests) result.capped = true;
    }
  }
  for (const operation of batch) {
    if (!canContinue()) { result.capped = true; break; }
    const matched = found.has(operation.remotePostId!) && !conflicting.has(operation.remotePostId!);
    result.checked++;
    const outcome = await prisma.$transaction(async tx => {
      if (!canContinue()) return "pending";
      // Same parent order as import/journal. Provider I/O finished before locks.
      let scoped = true;
      try {
        const mapping = await lockSwelloOperationScopeInTx(tx, operation.scheduledPostId, operation.accountMappingId, operation.scheduledPost.userId);
        if (mapping.platform !== operation.accountMapping.platform) scoped = false;
      }
      catch (error) { if (error instanceof SwelloJournalRefusal && error.reason === "SCOPE_CHANGED") scoped = false; else throw error; }
      await tx.$queryRaw`SELECT id FROM "SwelloOperation" WHERE id=${operation.id} FOR UPDATE`;
      const current = await tx.swelloOperation.findUnique({ where: { id: operation.id } });
      if (!canContinue()) return "pending";
      if (!current || current.state !== "RECEIPT_PENDING" || current.version !== operation.version || current.clientReference !== operation.clientReference || current.remoteAccountId !== operation.remoteAccountId || current.remoteContentId !== operation.remoteContentId || current.remotePostId !== operation.remotePostId) return "stale";
      if (scoped && matched) {
        const receipt = await confirmSwelloScheduleReceiptInTx(tx, { operationId: current.id, clientReference: current.clientReference, remoteAccountId: current.remoteAccountId, remoteContentId: current.remoteContentId!, remotePostId: current.remotePostId! }, new Date(), canContinue);
        // K14: the row that confirms the receipt may say Facebook was skipped.
        // Owed with the confirmation; the sweep below refunds it.
        if (receipt.state === "RECEIPT_CONFIRMED" && !receipt.facebookSkip && (found.get(current.remotePostId!) as { facebook_crosspost?: unknown }).facebook_crosspost === false) await tx.swelloOperation.update({ where: { id: current.id }, data: { facebookSkip: "OWED" } });
        return receipt.state === "RECEIPT_CONFIRMED" ? "confirmed" : "pending";
      }
      // Rotate unresolved checks, so one missing receipt cannot starve later
      // operations. Never extend firstAttemptAt, lease or the replay window.
      await tx.swelloOperation.update({ where: { id: current.id }, data: { updatedAt: new Date(), version: { increment: 1 } } });
      return "pending";
    }, txOptions);
    result[outcome]++;
  }
  // Reserve at most three GETs and one operation for a known-ID edit. These
  // rows are never passed to the schedule receipt confirmer or a sender.
  if (canContinue() && result.requests + 3 <= budget.maxRequests && result.checked < budget.maxOperations) {
    const edits = await prisma.$transaction(tx => tx.swelloOperation.findMany({
      where: { action: "PATCH", state: { in: ["ATTEMPTING", "UNKNOWN", "RECEIPT_PENDING"] }, firstAttemptAt: { not: null }, remoteContentId: { not: null }, remotePostId: { not: null } },
      select: { id: true, action: true, version: true, scheduledPostId: true, scheduledPost: { select: { userId: true } } },
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }], take: 1,
    }), txOptions);
    for (const edit of edits.filter(row => row.action === "PATCH")) {
      if (!canContinue()) break;
      result.checked++; result.requests += 3; // conservative upper bound
      try {
        const outcome = await reconcileRemoteSwelloEdit({ userId: edit.scheduledPost.userId, scheduledPostId: edit.scheduledPostId }, edit.id, { shouldContinue: canContinue });
        if (outcome.status === "RECEIPT_CONFIRMED") result.confirmed++; else result.pending++;
      } catch {
        // Even a revoked scope must not starve a later owner's receipt. This
        // bookkeeping CAS grants no send, identity change or receipt authority.
        if (canContinue()) await prisma.$transaction(tx => tx.swelloOperation.updateMany({ where: { id: edit.id, action: "PATCH", version: edit.version, OR: [{ state: { in: ["UNKNOWN", "RECEIPT_PENDING"] } }, { state: "ATTEMPTING", leaseExpiresAt: { lte: new Date() } }] }, data: { updatedAt: new Date(), version: { increment: 1 } } }), txOptions);
        result.pending++;
      }
    }
  }
  return result;
}

/** GET-only receipt + uncertain-send passes need the key and either switch:
 * their own flag, or dispatch itself (whatever is sent must be reconciled).
 * SWELLO_RECEIPT_RECONCILIATION_ENABLED=false is the explicit off switch. */
export function swelloReceiptReconciliationEnabled() {
  const flag = process.env.SWELLO_RECEIPT_RECONCILIATION_ENABLED;
  return swelloConfig() !== null && flag !== "false" && (flag === "true" || process.env.SWELLO_SCHEDULE_DISPATCH_ENABLED === "true");
}

/** Its own cron (worker/index.ts "swello-receipt-reconciliation"), never behind
 * the creators import: each pass runs and fails on its own (B4). */
export async function runSwelloReceiptReconciliation() {
  const config = swelloConfig();
  if (!config || !swelloReceiptReconciliationEnabled()) return { skipped: "disabled" as const };
  const shouldContinue = () => swelloReceiptReconciliationEnabled();
  const [receipts, unknownSchedules] = await Promise.allSettled([
    reconcileObservedSwelloReceipts(config, undefined, { shouldContinue }),
    reconcileUnknownSwelloSchedules(config, { shouldContinue }),
  ]);
  // After both: a receipt either pass just adopted, or a refund that failed
  // before, gets its owed Facebook unit back (K14). Local only, no provider I/O.
  const facebookSkips = shouldContinue() ? await refundOwedFacebookCrossposts().catch(() => ({ failed: true as const })) : { skipped: "disabled" as const };
  if (receipts.status === "rejected" && unknownSchedules.status === "rejected") throw receipts.reason;
  return {
    receipts: receipts.status === "fulfilled" ? receipts.value : { failed: true as const },
    unknownSchedules: unknownSchedules.status === "fulfilled" ? unknownSchedules.value : { failed: true as const },
    facebookSkips,
  };
}
