/**
 * lib/idempotency/batch-operation-record.ts — THE DURABLE HALF of batch-item
 * idempotency. Owner-approved 2026-08-11.
 *
 * ═══ WHY A SECOND MODULE AND NOT MORE OF batch-operations.ts ═══════════════
 * That module is Redis-only and is unit-tested with a Redis mock and no Prisma
 * mock. Importing `@/lib/prisma` into it would make every one of those tests
 * resolve a database client they never asked for. This file is the Postgres
 * side; the two are composed by the ROUTES, which already have both.
 *
 * ═══ WHAT IT CLOSES ════════════════════════════════════════════════════════
 * `batch-operations.ts` states its own residual risk exactly: the Redis claim is
 * a LEASE, not a record, and a process that dies between the Postgres commit and
 * `claimBatchOperation` leaves only a sentinel that EXPIRES after
 * `PENDING_TTL_SECONDS` (15 min). A retry after that window creates a SECOND
 * ScheduledPost and a SECOND debit. Its header names the fix — a
 * `@@unique(...)` table written inside the same transaction as the row — and
 * this is it.
 *
 * ⚠️ THE LEASE IS NOT REPLACED. The two cover different failures and both are
 * needed:
 *
 *   Redis `SET NX`  — two CONCURRENT submits. Cheap, and it refuses the second
 *                     attempt BEFORE it does any work.
 *   This table      — a SEQUENTIAL retry at any distance in time, including
 *                     after a crash and after the lease expired. It cannot
 *                     refuse early (the row is only written at commit) but it
 *                     cannot be lost either.
 *
 * ═══ THE CONSTRAINT IS LOAD-BEARING, NOT DECORATIVE ════════════════════════
 * {@link recordBatchOperation} runs on the CALLER'S transaction client, in the
 * same transaction as the ScheduledPost insert and its credit debit. A duplicate
 * raises P2002 and takes the whole transaction down with it — so the second post
 * and the second debit are rolled back BY POSTGRES, not by a code path that
 * remembered to check. {@link isDuplicateBatchOperation} lets the caller turn
 * that into an idempotent replay.
 */
import { Prisma } from "@prisma/client";
import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { BatchFlow, BatchOperationResult } from "@/lib/idempotency/batch-operations";

/** The base client OR an interactive-transaction client. */
type PrismaLike = PrismaClient | Prisma.TransactionClient;

/**
 * The logical identity of one staged batch item.
 *
 * `batchRunId` is optional at the client (BatchPlanPanel mints none) and is
 * stored as `"-"` when absent, EXACTLY as `batchOperationKey` does for the Redis
 * key — the two identities must degrade identically or they stop agreeing about
 * what a replay is.
 */
export interface BatchOperationIdentity {
  readonly flow: BatchFlow;
  readonly userId: string;
  readonly batchRunId: string | undefined;
  readonly ref: string;
}

/** The absent-batchRunId placeholder. Mirrors `batchOperationKey`. */
const NO_BATCH_RUN = "-";

function whereUnique(id: BatchOperationIdentity) {
  return {
    userId_flow_batchRunId_ref: {
      userId: id.userId,
      flow: id.flow,
      batchRunId: id.batchRunId ?? NO_BATCH_RUN,
      ref: id.ref,
    },
  };
}

/** True when `err` is the unique violation this table exists to raise. */
export function isDuplicateBatchOperation(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    return err.code === "P2002";
  }
  // Duck-typed fallback for test mocks and raw index violations — the same
  // shape lib/platform-org.ts accepts.
  if (typeof err === "object" && err !== null && "code" in err) {
    return (err as { code?: unknown }).code === "P2002";
  }
  return false;
}

/**
 * ⛳ Write the durable record. MUST be called on the SAME `tx` as the row it
 * identifies — passing the base client would leave a window where the post is
 * committed and its identity is not, which is the exact defect being fixed.
 *
 * Throws P2002 when this item already committed. The caller lets it unwind the
 * transaction and answers with {@link findBatchOperation}.
 */
export async function recordBatchOperation(
  tx: PrismaLike,
  id: BatchOperationIdentity,
  result: BatchOperationResult,
): Promise<void> {
  await tx.batchOperation.create({
    data: {
      userId: id.userId,
      flow: id.flow,
      batchRunId: id.batchRunId ?? NO_BATCH_RUN,
      ref: id.ref,
      postId: result.postId,
      ...(result.editRequestId ? { editRequestId: result.editRequestId } : {}),
    },
  });
}

/**
 * What a previous, COMMITTED attempt produced — from Postgres, so it survives a
 * Redis flush, a process death, and any amount of elapsed time.
 *
 * Returns null on a read error rather than throwing: a failure here must degrade
 * to today's Redis-only behaviour, never 500 a create the creator can still
 * legitimately make.
 */
export async function findBatchOperation(
  id: BatchOperationIdentity,
  client: PrismaLike = prisma,
): Promise<BatchOperationResult | null> {
  const row = await client.batchOperation
    .findUnique({
      where: whereUnique(id),
      select: { postId: true, editRequestId: true },
    })
    .catch((err: unknown) => {
      console.error(
        `[idempotency] could not read the durable record for ${id.flow}:${id.userId}:${id.ref} —` +
          ` a replay of this batch item falls back to the Redis lease alone:`,
        err,
      );
      return null;
    });
  if (!row) return null;
  return {
    postId: row.postId,
    ...(row.editRequestId ? { editRequestId: row.editRequestId } : {}),
  };
}

/**
 * Attach the EditRequest id to an already-recorded operation.
 *
 * Best-effort and deliberately NOT atomic with the record: on the batch-plan
 * path the editor handoff is a separate call that happens AFTER the planner row
 * commits, so there is no transaction spanning both. `postId` is the part that
 * must be atomic (it is what stops a duplicate row and a duplicate debit); this
 * only enriches the answer a later replay gets.
 */
export async function attachEditRequestToBatchOperation(
  id: BatchOperationIdentity,
  editRequestId: string,
  client: PrismaLike = prisma,
): Promise<void> {
  await client.batchOperation
    .update({ where: whereUnique(id), data: { editRequestId } })
    .catch((err: unknown) => {
      console.error(
        `[idempotency] could not attach editRequest ${editRequestId} to ${id.flow}:${id.userId}:${id.ref}` +
          ` — a durable replay will report the row without it:`,
        err,
      );
    });
}
