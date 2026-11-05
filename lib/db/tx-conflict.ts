/**
 * Detect a RETRYABLE Postgres transaction conflict — a deadlock or a
 * serialization failure that Postgres resolves by ABORTING one of the racing
 * transactions so the other can commit. The aborted operation, replayed once
 * the conflict has cleared, will typically succeed — so a caller may safely
 * retry it (or free a dedupe marker and let the next poll re-run it) instead
 * of treating the abort as a permanent failure and stranding the work.
 *
 * WHY THIS EXISTS (Inc 8 / codex-711 finding #1): the Ultra Drive READY attach
 * (lib/drive/ready-attach.ts) locks ScheduledPost → EditTask, while the editor
 * pool-submit (lib/editor/pool-submit.ts) locks EditTask → ScheduledPost. When
 * both run concurrently on the SAME (post, task) pair, Postgres can detect a
 * deadlock (SQLSTATE 40P01) and abort one side. If the READY attach is the
 * victim, its error must be recognized as transient so the worker can free the
 * pre-created Video's dedupe marker and let the next poll re-attach — instead
 * of logging and moving on, which would strand the delivery silently.
 *
 * SURFACING: Prisma reports BOTH a Postgres deadlock (40P01) and a
 * serialization failure (40001) from an interactive `$transaction` as
 * `PrismaClientKnownRequestError` with code "P2034" ("Transaction failed due
 * to a write conflict or a deadlock. Please retry your transaction."). We match
 * P2034 plus the raw SQLSTATEs defensively — a `$queryRaw` path or a future
 * client version may surface the native code (top-level `code` or `meta.code`)
 * instead of P2034.
 *
 * STRICT BY DESIGN: anything we cannot positively identify as a transient
 * conflict returns `false`. A genuine bug / infra error (or an AttachAbort
 * sentinel, or a P2002 unique violation) must NEVER be mistaken for a
 * safe-to-retry deadlock — misclassifying one would delete a Video that should
 * have been kept as a held import.
 */

/** Postgres SQLSTATEs that mean "retry the whole transaction". */
const RETRYABLE_SQLSTATES = new Set(["40P01", "40001"]);

/** Prisma's rolled-up code for an interactive-transaction write conflict / deadlock. */
const PRISMA_WRITE_CONFLICT_CODE = "P2034";

/**
 * True iff `err` is a retryable Postgres transaction conflict (deadlock /
 * serialization failure), whether surfaced as Prisma's P2034 or as a raw
 * SQLSTATE (40P01 deadlock_detected / 40001 serialization_failure) on either
 * the top-level `code` or a nested `meta.code`.
 */
export function isRetryableTxConflict(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;

  const code = (err as { code?: unknown }).code;
  if (code === PRISMA_WRITE_CONFLICT_CODE) return true;
  if (typeof code === "string" && RETRYABLE_SQLSTATES.has(code)) return true;

  const metaCode = (err as { meta?: { code?: unknown } }).meta?.code;
  if (typeof metaCode === "string" && RETRYABLE_SQLSTATES.has(metaCode)) {
    return true;
  }

  return false;
}

/**
 * Thrown INSIDE a transaction body to ask `retryOnceOnTxConflict` for its one
 * retry — e.g. a lock-ordered writer that resolved a post's group, took the
 * locks, and found the post had moved to another group meanwhile (it must
 * re-take the locks in order rather than lock a second group out of order).
 */
export class RetryTxSignal extends Error {}

/** The transaction still conflicted after its one retry. Answer 409 "try again". */
export class TxConflictAfterRetry extends Error {}

/** The 409 body for TxConflictAfterRetry — the client can simply retry. */
export const TX_CONFLICT_RETRY_MESSAGE =
  "Someone else is changing this video right now. Please try again.";

/**
 * Run `fn` (a whole transaction); on a retryable conflict (deadlock /
 * serialization failure, see isRetryableTxConflict) or a RetryTxSignal, run
 * it ONCE more. A second conflict throws TxConflictAfterRetry; any other error
 * propagates unchanged. `fn` must be safe to re-run from scratch — an
 * aborted transaction wrote nothing.
 */
export async function retryOnceOnTxConflict<T>(fn: () => Promise<T>): Promise<T> {
  const retryable = (err: unknown) =>
    err instanceof RetryTxSignal || isRetryableTxConflict(err);
  try {
    return await fn();
  } catch (err) {
    if (!retryable(err)) throw err;
  }
  try {
    return await fn();
  } catch (err) {
    if (retryable(err)) throw new TxConflictAfterRetry();
    throw err;
  }
}
