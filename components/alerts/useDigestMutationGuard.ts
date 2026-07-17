import { useMemo, useRef } from "react";

/**
 * Parent-owned, ref-backed guard shared by the bulk digest switch
 * (AlertsDigestToggle) and the per-creator rows (AlertsDigestCreatorList).
 *
 * Two independent, fully-synchronous mechanisms (refs, not state) so they take
 * effect in the SAME event-loop tick a handler fires — BEFORE React has
 * flushed the state updates / passive effects that drive the `disabled` and
 * `rowBusy` props. The old effect-mirrored exclusion lagged a render, so a
 * bulk set and a row set dispatched in one batch could both fire:
 *
 *  1. A mutual-exclusion LOCK:
 *       - "bulk" is fully exclusive — it acquires only from idle, and while it
 *         is held every row acquire fails.
 *       - "row" is exclusive against bulk but CONCURRENT with other rows,
 *         preserving the per-row in-flight design where two DIFFERENT rows may
 *         mutate at once. Row acquisition is ID-AWARE: a second acquire of an
 *         already-active row id is rejected, so two clicks on the SAME row in
 *         one React batch (both closures see the stale, empty `savingIds`)
 *         resolve to exactly one PATCH — the reentrancy the un-tracked "row"
 *         holder used to wave through (round 5, finding 1).
 *     Both bulk and row handlers `tryAcquire*` synchronously before issuing any
 *     network call; the loser no-ops. (Test-send never takes the lock — it is
 *     intentionally exempt.)
 *
 *  2. A mutation EPOCH, bumped whenever a bulk/row mutation is APPLIED (or
 *     rolled back, or resolved ambiguously by a timeout). A list GET snapshots
 *     the epoch when it STARTS and, on resolve, discards its payload if the
 *     epoch advanced — so a slow GET carrying pre-mutation flags can never
 *     overwrite freshly-mutated rows.
 */

/** Bounded timeout for a mutation PATCH. A stalled `fetch` that never settles
 *  would otherwise hold the lock (and the row/saving state) until reload — the
 *  non-settling-write hazard (round 5, finding 3). On expiry the in-flight
 *  request is aborted; the caller treats the abort as an AMBIGUOUS write (the
 *  server may or may not have committed) and re-fetches authoritative state
 *  rather than blind-rolling-back the optimistic value. */
export const DIGEST_PATCH_TIMEOUT_MS = 15_000;

/** Spaced delays (ms) for post-timeout reconciliation re-reads (round 6,
 *  codex finding 3). Aborting the browser `fetch` does NOT cancel the Next
 *  route / Prisma write, so the FIRST re-read can race a late server commit and
 *  read the OLD value. We therefore re-read on a small BOUNDED schedule and let
 *  the LAST successful read win, so a commit that lands within the window is
 *  picked up. The schedule is bounded (never unbounded polling): a commit that
 *  lands AFTER the last read is not observed until the next interaction, and if
 *  every read fails the caller surfaces a retry affordance rather than
 *  confidently-stale UI. `0` first = read immediately, then at +400ms, +1200ms. */
export const DIGEST_RECONCILE_BACKOFF_MS: readonly number[] = [0, 400, 1200];

/** Outcome of a bounded-backoff reconciliation: `converged` = at least one read
 *  applied authoritative state; `failed` = every read in the schedule failed
 *  (surface a retry); `yielded` = a newer mutation superseded the reconcile
 *  (its optimistic/committed state wins — do not clobber it). */
export type ReconcileOutcome = "converged" | "failed" | "yielded";

/**
 * Run a bounded-backoff reconciliation. Walks `delays`, sleeping the (non-zero)
 * delay before each `read()`. `read` performs one authoritative GET and applies
 * it, returning true iff it applied (false on a non-OK / thrown / stale read).
 * The LAST successful read wins (no early stop), so a late commit that lands
 * mid-schedule is picked up. `shouldYield` is checked before and after each
 * read: when it returns true a newer mutation is in progress, so we stop
 * WITHOUT applying (its state must win). Returns `converged` if any read
 * applied, `failed` if none did, `yielded` if superseded.
 */
export async function reconcileWithBackoff(
  read: () => Promise<boolean>,
  shouldYield: () => boolean,
  delays: readonly number[] = DIGEST_RECONCILE_BACKOFF_MS,
): Promise<ReconcileOutcome> {
  let anyApplied = false;
  for (const delay of delays) {
    if (delay > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, delay));
    }
    if (shouldYield()) return "yielded";
    const applied = await read();
    if (shouldYield()) return "yielded";
    if (applied) anyApplied = true;
  }
  return anyApplied ? "converged" : "failed";
}

export interface DigestMutationGuard {
  /** Synchronously take the exclusive bulk lock. Returns false unless the lock
   *  is fully idle (no bulk, no rows). */
  tryAcquireBulk: () => boolean;
  /** Release the bulk lock (call in a finally). */
  releaseBulk: () => void;
  /** Synchronously take the row lock for a specific creator id. Returns false
   *  if a bulk set holds the lock OR this exact id is already active. Different
   *  ids acquire concurrently. */
  tryAcquireRow: (id: string) => boolean;
  /** Release the row lock for `id` (call in a finally). Idempotent for an id
   *  that is not currently held. */
  releaseRow: (id: string) => void;
  /** Bump the mutation epoch — call when a mutation is applied, rolled back, or
   *  resolved ambiguously (timeout). */
  bumpEpoch: () => void;
  /** Read the current mutation epoch (snapshot it when a list GET starts). */
  readEpoch: () => number;
}

export function useDigestMutationGuard(): DigestMutationGuard {
  const modeRef = useRef<"idle" | "bulk" | "row">("idle");
  // The set of row ids currently holding the row lock — ID-aware so a duplicate
  // acquire of the same row (same-batch double click) is rejected while other
  // rows stay concurrent. Ref-held and mutated in place: correctness depends on
  // the update being visible synchronously within the acquiring tick.
  const activeRowsRef = useRef<Set<string>>(new Set());
  const epochRef = useRef(0);

  return useMemo<DigestMutationGuard>(
    () => ({
      tryAcquireBulk: () => {
        if (modeRef.current !== "idle") return false;
        modeRef.current = "bulk";
        return true;
      },
      releaseBulk: () => {
        modeRef.current = "idle";
      },
      tryAcquireRow: (id) => {
        // Blocked by an in-flight bulk set.
        if (modeRef.current === "bulk") return false;
        // Same-row reentrancy: this id is already mutating — reject the second
        // dispatch so only one PATCH fires (finding 1).
        if (activeRowsRef.current.has(id)) return false;
        activeRowsRef.current.add(id);
        modeRef.current = "row";
        return true;
      },
      releaseRow: (id) => {
        activeRowsRef.current.delete(id);
        if (activeRowsRef.current.size === 0) modeRef.current = "idle";
      },
      bumpEpoch: () => {
        epochRef.current += 1;
      },
      readEpoch: () => epochRef.current,
    }),
    [],
  );
}
