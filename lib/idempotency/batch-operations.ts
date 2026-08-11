/**
 * THE LOGICAL OPERATION ID FOR ONE STAGED BATCH ITEM.
 *
 * ═══ THE DEFECT THIS CLOSES ════════════════════════════════════════════════
 * Both bulk flows (`runBatchPost` → `POST /api/posts`, `runBatchPlan` →
 * `POST /api/posts/batch-plan`) could commit a row, lose the RESPONSE, report
 * the item as retryable, and then create a SECOND row — with a second debit —
 * when the creator pressed Retry. The existing keys could not prevent it:
 *
 *   · `scheduledPostChargeKey(postId)` is derived from a row that does not
 *     exist until the create succeeds, so a retry mints a NEW post id and
 *     therefore a NEW debit key. It dedupes a repeat of the SAME charge, never
 *     two charges for two rows.
 *   · `CreditLedgerEntry.idempotencyKey` is UNIQUE and would dedupe a debit —
 *     but it is only written WHEN a debit happens, and the API rail is free on
 *     every plan (lib/scheduling/hooks.ts). The overwhelmingly common batch
 *     writes no ledger row at all, so the ledger cannot carry this identity.
 *   · `videoId` is too broad: reposting the same clip is legitimate, and the
 *     panel's retry used to re-upload and mint a different one anyway.
 *
 * So the identity is the CLIENT'S: a `batchRunId` minted once when the batch is
 * staged, plus the item's stable `ref`, scoped to the user. It survives a retry
 * unchanged, which is the entire property the fix needs.
 *
 * ═══ WHY REDIS AND NOT A TABLE ═════════════════════════════════════════════
 * A `@unique(userId, batchRunId, ref)` column on a dedicated table is the
 * durable form and is the recommended follow-up (see the migration note in this
 * lane's report). It is not here because a schema change was out of scope for
 * this fix, and every alternative that avoided one was worse: there is no spare
 * unique column on `ScheduledPost`, and the credit ledger is empty on the free
 * rail (above).
 *
 * Redis is not a cache of convenience here — it is the same store the rate
 * limiter and BullMQ already depend on for correctness on every request this
 * code path makes. The TTL is 24h, which is orders of magnitude longer than the
 * window a "Retry the failures" press lives in (seconds to minutes).
 *
 * ⚠️ IT FAILS OPEN, DELIBERATELY AND VISIBLY. A Redis outage returns "no prior
 * operation", which is exactly today's behaviour — a duplicate becomes possible
 * again. The alternative (fail closed) would refuse to schedule ANY post while
 * Redis is down, turning a duplicate-charge risk into a total outage of the
 * create path. Both misses are logged.
 *
 * ponytail: GET-then-SET, not a two-phase NX claim. Two genuinely CONCURRENT
 * submits of the same key can still both commit. The failure mode this exists
 * for is sequential (commit → lost response → human presses Retry), and by then
 * the claim is written. Upgrade path: SET NX with a pending sentinel, or the
 * Postgres unique index.
 */
import { sharedRedis } from "@/lib/rate-limit";

/**
 * WHICH bulk flow an operation belongs to.
 *
 * The two flows are separate namespaces on purpose: they mint DIFFERENT things
 * (a real scheduled post vs a targetless planner row) and a creator can run
 * both. Sharing one namespace would let a plan item's key answer a post item's
 * replay check and hand back a planner row id as though it were a scheduled
 * post — silently swallowing a post the creator asked for.
 */
export type BatchFlow = "batch-post" | "batch-plan";

/** What the first, successful attempt produced. Returned verbatim on a replay. */
export interface BatchOperationResult {
  /** The `ScheduledPost.id` the original attempt created. */
  readonly postId: string;
  /** The `EditRequest.id`, when this item was also sent to the editors. */
  readonly editRequestId?: string;
}

/** 24 hours. A retry is a button press; this is generous by three orders. */
const TTL_SECONDS = 86_400;

/**
 * The key. `userId` is inside it, so one creator's batch can never answer
 * another's — client-supplied `batchRunId`/`ref` are opaque and untrusted, and
 * both are length-capped by the routes' zod schemas before they arrive here.
 *
 * `batchRunId` is optional because `BatchPlanPanel` does not mint one yet. The
 * `-` placeholder degrades the identity to `(userId, ref)`, which is still
 * stable across a retry (`nextStagedRef` is minted at staging time and every
 * retry path preserves it) — it is simply weaker against a ref collision
 * between two of the same creator's batches. Supplying a `batchRunId` removes
 * that residue entirely.
 */
export function batchOperationKey(
  flow: BatchFlow,
  userId: string,
  batchRunId: string | undefined,
  ref: string,
): string {
  return `bop:${flow}:${userId}:${batchRunId ?? "-"}:${ref}`;
}

/** What a previous, COMMITTED attempt produced, or null if there was none. */
export async function readBatchOperation(
  key: string,
): Promise<BatchOperationResult | null> {
  try {
    const raw = await sharedRedis().get(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as BatchOperationResult;
    return typeof parsed?.postId === "string" ? parsed : null;
  } catch (err) {
    console.error(
      `[idempotency] could not read ${key} — a replay of this batch item may duplicate:`,
      err,
    );
    return null;
  }
}

/**
 * Claim the key for a COMMITTED operation.
 *
 * ⚠️ ONLY EVER CALLED AFTER THE ROW EXISTS. A pre-commit refusal (429, a plan
 * cap, a validation 400, an unaffordable premium quote) must leave the key
 * unclaimed so the creator can fix the cause and retry freely — that is the
 * whole reason this is a post-commit write and not a reservation.
 */
export async function claimBatchOperation(
  key: string,
  result: BatchOperationResult,
): Promise<void> {
  try {
    await sharedRedis().set(key, JSON.stringify(result), "EX", TTL_SECONDS);
  } catch (err) {
    console.error(
      `[idempotency] could not claim ${key} for post ${result.postId} — ` +
        `a retry of this batch item may duplicate it:`,
      err,
    );
  }
}
