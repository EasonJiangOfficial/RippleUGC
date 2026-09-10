import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { SwelloClient } from "./client";
import type { SwelloConfig } from "./config";
import { confirmSwelloScheduleReceiptInTx, lockSwelloOperationScopeInTx, SwelloJournalRefusal } from "./operation-journal";
import { reconcileRemoteSwelloEdit } from "./remote-edit";

const txOptions = { maxWait: 1_000, timeout: 3_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted };
const DEFAULT_BUDGET = { maxOperations: 10, maxRequests: 6, maxDurationMs: 30_000 };

/** GET-only reconciliation for a schedule whose successful response ALREADY
 * supplied stable remote IDs. Unknown commits without those IDs are untouched.
 * Confirmation means accepted by the provider, never published/paid/refunded.
 * The all-status feed is matched by globally unique post ID plus content and
 * platform identity. An optional account ID must not contradict the receipt. */
export async function reconcileObservedSwelloReceipts(config: SwelloConfig, budget = DEFAULT_BUDGET, control: { shouldContinue?: () => boolean } = {}) {
  if (!Number.isInteger(budget.maxOperations) || budget.maxOperations < 1 || budget.maxOperations > 10 || !Number.isInteger(budget.maxRequests) || budget.maxRequests < 1 || budget.maxRequests > 6 || !Number.isInteger(budget.maxDurationMs) || budget.maxDurationMs < 1 || budget.maxDurationMs > 30_000) throw new Error("Invalid receipt reconciliation budget");
  const deadline = Date.now() + budget.maxDurationMs;
  const canContinue = () => Date.now() < deadline && control.shouldContinue?.() !== false;
  const candidates = await prisma.$transaction(tx => tx.swelloOperation.findMany({
    where: { action: "SCHEDULE", state: "RECEIPT_PENDING", firstAttemptAt: { not: null }, remoteContentId: { not: null }, remotePostId: { not: null } },
    select: { id: true, version: true, scheduledPostId: true, accountMappingId: true, clientReference: true, remoteAccountId: true, remoteContentId: true, remotePostId: true, scheduledPost: { select: { userId: true } }, accountMapping: { select: { platform: true } } },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }], take: budget.maxOperations + 1,
  }), txOptions);
  const result = { checked: 0, confirmed: 0, pending: 0, stale: 0, requests: 0, capped: candidates.length > budget.maxOperations };
  for (const operation of candidates.slice(0, budget.maxOperations)) {
    if (!canContinue() || result.requests >= budget.maxRequests) { result.capped = true; break; }
    let cursor: string | undefined;
    let matched = false, invalid = false, complete = false;
    const seen = new Set<string>(), postIds = new Set<string>();
    while (canContinue() && result.requests < budget.maxRequests) {
      const client = new SwelloClient({ ...config, timeoutMs: Math.max(1, Math.min(5_000, deadline - Date.now())) });
      result.requests++;
      const page = await client.posts({ status: "all", limit: 500, ...(cursor ? { cursor } : {}) });
      if (!canContinue()) break;
      for (const post of page.data.posts) {
        if (postIds.has(post.id)) invalid = true;
        postIds.add(post.id);
        if (post.id === operation.remotePostId) {
          if ((post.account_id === undefined || post.account_id === operation.remoteAccountId) && post.content_id === operation.remoteContentId && post.platform === operation.accountMapping.platform.toLowerCase() && (!("client_reference" in post) || post.client_reference === operation.clientReference)) matched = true;
          else invalid = true;
        }
      }
      // IDs are globally unique by contract. Validate the whole observed page,
      // then settle a known match without an unbounded audit of later history.
      // Missing matches remain subject to the request/deadline cap.
      if (matched || !page.data.has_more) { complete = true; break; }
      const next = page.data.next_cursor;
      if (!next || seen.has(next)) { invalid = true; break; }
      seen.add(next); cursor = next;
    }
    if (!complete && !invalid) result.capped = true;
    result.checked++;
    if (!canContinue()) { result.capped = true; break; }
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
      if (scoped && complete && matched && !invalid) {
        const receipt = await confirmSwelloScheduleReceiptInTx(tx, { operationId: current.id, clientReference: current.clientReference, remoteAccountId: current.remoteAccountId, remoteContentId: current.remoteContentId!, remotePostId: current.remotePostId! }, new Date(), canContinue);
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
