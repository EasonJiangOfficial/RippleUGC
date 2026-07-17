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

/** ABSOLUTE offsets (ms) from the schedule start at which each post-timeout
 *  reconciliation re-read is ATTEMPTED (round 6, codex finding 3; round 7,
 *  finding 4). Aborting the browser `fetch` does NOT cancel the Next route /
 *  Prisma write, so the FIRST re-read can race a late server commit and read the
 *  OLD value. We therefore re-read on a small BOUNDED schedule and let the LAST
 *  successful read win, so a commit that lands within the window is picked up.
 *  The schedule is bounded (never unbounded polling): a commit that lands AFTER
 *  the last read is not observed until the next interaction, and if every read
 *  fails the caller surfaces a retry affordance rather than confidently-stale UI.
 *
 *  These are ABSOLUTE offsets, NOT inter-read gaps: read immediately (0ms), then
 *  at +400ms, then at +1200ms (measured from the schedule start).
 *  `reconcileWithBackoff` sleeps the DELTA between consecutive offsets, so the
 *  reads land at exactly these times when each read resolves promptly. (Round 7
 *  finding 4: the previous loop treated the array as cumulative GAPS, so `1200`
 *  actually fired the third read at 1600ms — code, doc, and tests now agree on
 *  the absolute-offset reading.) A read aborted at DIGEST_RECONCILE_READ_TIMEOUT_MS
 *  pushes the later reads out by that much. */
export const DIGEST_RECONCILE_BACKOFF_MS: readonly number[] = [0, 400, 1200];

/** Bounded wall-clock per reconciliation GET (round 7, codex finding 3). Each
 *  reconcile re-read gets its OWN AbortController armed with this timeout, so a
 *  reconciliation GET that never settles cannot block the schedule forever: the
 *  stalled read is aborted, counts as a failed read, and the loop advances to
 *  the next offset (or, if every read fails, surfaces the retry affordance). A
 *  late response to an aborted read can never mutate state — the fetch rejects
 *  and the post-await `shouldYield` guard already blocks any stale apply. */
export const DIGEST_RECONCILE_READ_TIMEOUT_MS = 10_000;

/** Outcome of a bounded-backoff reconciliation: `converged` = at least one read
 *  applied authoritative state; `failed` = every read in the schedule failed
 *  (surface a retry); `yielded` = a newer mutation superseded the reconcile
 *  (its optimistic/committed state wins — do not clobber it). */
export type ReconcileOutcome = "converged" | "failed" | "yielded";

/**
 * Run a bounded-backoff reconciliation. Walks `offsets` — treated as ABSOLUTE
 * offsets from the schedule start (NOT inter-read gaps) — sleeping only the
 * DELTA between the previous offset and the current one before each `read()`, so
 * a read scheduled at absolute offset N fires at ~N ms when reads resolve
 * promptly (round 7, finding 4: the previous cumulative-gap loop fired the last
 * read late). `read` performs one authoritative GET and applies it, returning
 * true iff it applied (false on a non-OK / thrown / timed-out / stale read). The
 * LAST successful read wins (no early stop), so a late commit that lands
 * mid-schedule is picked up. `shouldYield` is checked before and after each
 * read: when it returns true a newer mutation is in progress, so we stop WITHOUT
 * applying (its state must win). Returns `converged` if any read applied,
 * `failed` if none did, `yielded` if superseded.
 */
export async function reconcileWithBackoff(
  read: () => Promise<boolean>,
  shouldYield: () => boolean,
  offsets: readonly number[] = DIGEST_RECONCILE_BACKOFF_MS,
): Promise<ReconcileOutcome> {
  let anyApplied = false;
  let elapsed = 0;
  for (const offset of offsets) {
    const wait = offset - elapsed;
    if (wait > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, wait));
      elapsed = offset;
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
  /** True when NO mutation (bulk or any row) is in flight. Reconciliation runs
   *  ONLY when this is true (round 7, directive A) — a reconcile requested or
   *  yielded while a mutation is in flight is deferred and re-run on the next
   *  settle, so 'yielded' always converges to a later authoritative read and can
   *  never strand divergence. */
  isIdle: () => boolean;
  /** Subscribe to the moment the guard returns to idle (the last in-flight bulk
   *  or row mutation released). Returns an unsubscribe fn. Used to re-run a
   *  deferred reconcile the instant every superseding mutation has settled. */
  onSettle: (listener: () => void) => () => void;
}

export function useDigestMutationGuard(): DigestMutationGuard {
  const modeRef = useRef<"idle" | "bulk" | "row">("idle");
  // The set of row ids currently holding the row lock — ID-aware so a duplicate
  // acquire of the same row (same-batch double click) is rejected while other
  // rows stay concurrent. Ref-held and mutated in place: correctness depends on
  // the update being visible synchronously within the acquiring tick.
  const activeRowsRef = useRef<Set<string>>(new Set());
  const epochRef = useRef(0);
  // Listeners fired the instant the guard transitions back to idle (round 7,
  // directive A). Ref-held so the memoized guard closures see the live set.
  const settleListenersRef = useRef<Set<() => void>>(new Set());

  return useMemo<DigestMutationGuard>(() => {
    const fireSettle = () => {
      // Snapshot so a listener that (un)subscribes mid-iteration can't mutate
      // the set we're walking.
      for (const fn of Array.from(settleListenersRef.current)) fn();
    };
    return {
      tryAcquireBulk: () => {
        if (modeRef.current !== "idle") return false;
        modeRef.current = "bulk";
        return true;
      },
      releaseBulk: () => {
        modeRef.current = "idle";
        fireSettle();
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
        if (activeRowsRef.current.size === 0) {
          modeRef.current = "idle";
          fireSettle();
        }
      },
      bumpEpoch: () => {
        epochRef.current += 1;
      },
      readEpoch: () => epochRef.current,
      isIdle: () => modeRef.current === "idle",
      onSettle: (listener) => {
        settleListenersRef.current.add(listener);
        return () => {
          settleListenersRef.current.delete(listener);
        };
      },
    };
  }, []);
}
