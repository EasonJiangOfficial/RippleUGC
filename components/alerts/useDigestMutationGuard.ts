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
 *  1. A mutual-exclusion LOCK with holders:
 *       - "bulk" is fully exclusive — it acquires only from idle, and while it
 *         is held every row acquire fails.
 *       - "row" is exclusive against bulk but CONCURRENT with other rows
 *         (reference-counted), preserving the per-row in-flight design where
 *         two different rows may mutate at once.
 *     Both bulk and row handlers `tryAcquire` synchronously before issuing any
 *     network call; the loser no-ops. (Test-send never takes the lock — it is
 *     intentionally exempt.)
 *
 *  2. A mutation EPOCH, bumped whenever a bulk/row mutation is APPLIED (or
 *     rolled back). A list GET snapshots the epoch when it STARTS and, on
 *     resolve, discards its payload if the epoch advanced — so a slow GET
 *     carrying pre-mutation flags can never overwrite freshly-mutated rows.
 */
export type DigestMutationHolder = "bulk" | "row";

export interface DigestMutationGuard {
  /** Synchronously take the shared lock for `holder`. Returns false if the
   *  lock is held in a conflicting mode (bulk vs anything, or a row while bulk
   *  holds it). Concurrent rows both succeed. */
  tryAcquire: (holder: DigestMutationHolder) => boolean;
  /** Release the shared lock for `holder` (call in a finally). */
  release: (holder: DigestMutationHolder) => void;
  /** Bump the mutation epoch — call when a mutation is applied or rolled back. */
  bumpEpoch: () => void;
  /** Read the current mutation epoch (snapshot it when a list GET starts). */
  readEpoch: () => number;
}

export function useDigestMutationGuard(): DigestMutationGuard {
  const modeRef = useRef<"idle" | "bulk" | "row">("idle");
  const rowCountRef = useRef(0);
  const epochRef = useRef(0);

  return useMemo<DigestMutationGuard>(
    () => ({
      tryAcquire: (holder) => {
        const mode = modeRef.current;
        if (holder === "bulk") {
          if (mode !== "idle") return false;
          modeRef.current = "bulk";
          return true;
        }
        // holder === "row": blocked only by an in-flight bulk set; multiple
        // rows may hold the lock at once.
        if (mode === "bulk") return false;
        modeRef.current = "row";
        rowCountRef.current += 1;
        return true;
      },
      release: (holder) => {
        if (holder === "bulk") {
          modeRef.current = "idle";
          return;
        }
        rowCountRef.current = Math.max(0, rowCountRef.current - 1);
        if (rowCountRef.current === 0) modeRef.current = "idle";
      },
      bumpEpoch: () => {
        epochRef.current += 1;
      },
      readEpoch: () => epochRef.current,
    }),
    [],
  );
}
