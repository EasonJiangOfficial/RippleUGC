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
 *
 * ═══ IT IS A TWO-PHASE CLAIM, AND THE FIRST PHASE IS THE POINT ═════════════
 * It used to be GET-then-SET, with the SET after the commit. Codex (gpt-5.6,
 * 2026-08, HIGH) showed that this is not idempotency at all, it is a race with
 * a comfortable name:
 *
 *   A: GET → null.        B: GET → null.
 *   A creates post P1 and debits on a P1-derived credit key.
 *   B creates post P2 and debits on a P2-derived credit key.
 *   A SETs {postId:P1}; B SETs {postId:P2}, overwriting A.
 *
 * Both charges stand, because every credit key downstream is derived from the
 * row that was just created — `scheduledPostChargeKey(postId)` and
 * `editRequestChargeKey(editRequestId)` both are — so two rows are two prices.
 * The ledger's unique `idempotencyKey` cannot collide two keys that differ.
 *
 * So the claim is taken with `SET NX` BEFORE the write and upgraded to the
 * result after it:
 *
 *   {@link beginBatchOperation}    → claimed | replay | in-flight | unavailable
 *   {@link claimBatchOperation}    → upgrade the claim to the committed result
 *   {@link releaseBatchOperation}  → hand it back, ONLY when nothing committed
 *
 * ⚠️ WHAT THIS DOES **NOT** CLOSE, AND SAYING SO IS PART OF THE FIX. A pending
 * claim is a lease, not a record. If a process dies between the DB commit and
 * `claimBatchOperation`, the sentinel is all that remains — and it EXPIRES. A
 * retry inside {@link PENDING_TTL_SECONDS} is answered "in flight" and cannot
 * duplicate; a retry after it can. That window is unclosable in Redis, because
 * the thing that must be durable is the association between the client's key
 * and a COMMITTED Postgres row. The durable form remains a
 * `@@unique([userId, batchRunId, ref])` table written inside the same
 * transaction as the row — a schema change, and therefore the owner's call.
 *
 * ⚠️ IT STILL FAILS OPEN, DELIBERATELY AND VISIBLY. A Redis outage returns
 * `unavailable` and the caller proceeds — which is exactly today's behaviour, a
 * duplicate becomes possible again. Failing closed would refuse to schedule ANY
 * post while Redis is down, turning a duplicate-charge risk into a total outage
 * of the create path. Every miss is logged.
 */
import { sharedRedis } from "@/lib/rate-limit";

/**
 * WHICH flow an operation belongs to.
 *
 * These are separate namespaces on purpose: they mint DIFFERENT things (a
 * real scheduled post vs a targetless planner row vs a single "+ Add" draft
 * shell) and a creator can run more than one at once. Sharing one namespace
 * would let one flow's key answer another's replay check and hand back the
 * wrong kind of row as though it were what was asked for — silently
 * swallowing a post the creator actually wanted.
 *
 * `"draft-create"` — the planner's single "+ Add" row (`POST
 * /api/posts/draft`), added for the SAME defect class the two bulk flows
 * were fixed for: an insert can commit while its response is lost, and a
 * creator who did not see it land presses the button again. See
 * `app/api/posts/draft/route.ts` — that route uses ONLY the durable half
 * (`lib/idempotency/batch-operation-record.ts`), not the Redis lease here:
 * a single click has no concurrent-race window worth a two-phase claim, and
 * the unique constraint on `BatchOperation` is what actually stops a
 * duplicate row regardless.
 */
export type BatchFlow = "batch-post" | "batch-plan" | "draft-create";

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
 * How long an UNFINISHED attempt holds the key.
 *
 * Both ends of this number are a real cost, which is why it is neither the
 * request timeout nor the 24h of a committed claim:
 *
 *   TOO SHORT — a process that dies between the DB commit and the claim upgrade
 *     lets the sentinel expire, and the retry duplicates the row and its debit.
 *     That is the residual window in the header, and this value IS its width.
 *   TOO LONG  — a process that dies BEFORE committing anything leaves the item
 *     un-retryable for the whole lease. The creator is not stuck (re-staging the
 *     batch mints a fresh `batchRunId`), but they are told to wait.
 *
 * 15 minutes puts every realistic Retry press — seconds after a failed batch —
 * safely inside it, which is the only window the defect actually lives in.
 */
export const PENDING_TTL_SECONDS = 900;

/**
 * The sentinel written by phase one. Deliberately NOT valid `BatchOperationResult`
 * JSON, so `readBatchOperation` reads it as "no committed operation" — an older
 * reader can never mistake a lease for a result.
 */
const PENDING_PREFIX = "pending:";

/**
 * Compare-and-delete. A plain `DEL` would let a caller whose lease had already
 * expired (and been re-taken by the retry it was blocking) delete the NEW
 * holder's claim — or, worse, a committed result.
 */
const RELEASE_IF_MINE = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;

/** The outcome of phase one. */
export type BatchOperationClaim =
  /** This attempt owns the key. It MUST finalise or release it. */
  | { readonly state: "claimed"; readonly token: string }
  /** A previous attempt committed. Answer with ITS ids; create nothing. */
  | { readonly state: "replay"; readonly result: BatchOperationResult }
  /** Another attempt holds the lease. It may already have committed. */
  | { readonly state: "in-flight" }
  /** Redis could not answer. Fail OPEN — proceed, unprotected, loudly. */
  | { readonly state: "unavailable" };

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
    // An in-flight lease ("pending:…") is not a committed result: no replay yet,
    // and not a parse error worth an alarm (every parallel identical create hit it).
    if (raw.startsWith(PENDING_PREFIX)) return null;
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
 * ⛳ PHASE ONE — take the key BEFORE the write, or find out who has it.
 *
 * Call this as LATE as possible, immediately before the first write of the
 * operation. Everything a request can refuse on beforehand (a 429, a plan cap, a
 * validation 400, an unaffordable premium quote) belongs ABOVE this line, so
 * that a refusal leaves the key untouched and the creator can fix the cause and
 * retry freely — the property the old post-commit-only write bought, and the one
 * a naive "claim it at the top of the handler" would throw away.
 */
export async function beginBatchOperation(
  key: string,
): Promise<BatchOperationClaim> {
  const token = `${PENDING_PREFIX}${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  try {
    const taken = await sharedRedis().set(
      key,
      token,
      "EX",
      PENDING_TTL_SECONDS,
      "NX",
    );
    if (taken === "OK") return { state: "claimed", token };

    // Someone else holds it. A parseable value is a COMMITTED result; anything
    // else is another attempt's live lease.
    const prior = await readBatchOperation(key);
    return prior ? { state: "replay", result: prior } : { state: "in-flight" };
  } catch (err) {
    console.error(
      `[idempotency] could not claim ${key} — this operation runs UNPROTECTED ` +
        `and a concurrent submit or a replay of it may duplicate:`,
      err,
    );
    return { state: "unavailable" };
  }
}

/**
 * Hand the key back. ONLY when nothing was committed.
 *
 * ⚠️ CALLING THIS AFTER A COMMIT RE-ARMS THE DUPLICATE. Every call site must be
 * on a path that PROVES no row exists — a typed refusal, a rolled-back
 * transaction. On an UNKNOWN failure, do not release: leaving the lease in place
 * costs the creator a wait and saves them a double charge.
 */
export async function releaseBatchOperation(
  key: string,
  token: string,
): Promise<void> {
  try {
    await sharedRedis().eval(RELEASE_IF_MINE, 1, key, token);
  } catch (err) {
    // Harmless: the lease expires on its own. The item is un-retryable until
    // then, which is the safe direction.
    console.error(`[idempotency] could not release ${key}:`, err);
  }
}

/**
 * ⛳ PHASE TWO — upgrade this attempt's lease to the COMMITTED result.
 *
 * ⚠️ ONLY EVER CALLED AFTER THE ROW EXISTS. Unconditional by design: the caller
 * holds the lease (or Redis was unavailable and there is nothing to hold), so
 * there is no one to lose a race against — and if the lease HAS expired under a
 * very slow request, writing the result is still strictly better than leaving
 * the key empty.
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
