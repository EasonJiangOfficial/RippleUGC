/**
 * A PROCESS-WIDE, FAIR budget for simultaneous S3 part PUTs.
 *
 * THE BUG THIS EXISTS TO FIX. `MAX_CONCURRENT_PARTS` was chosen to sit just
 * under the ~6-connections-per-origin ceiling browsers enforce for HTTP/1.1 —
 * correct reasoning, but it was applied PER UPLOAD. Four lesson videos dragged
 * in together therefore asked the browser for 4 x 5 = 20 simultaneous PUTs to
 * the same S3 origin. The browser opens ~6 sockets and QUEUES the other ~14,
 * roughly in issue order, so:
 *
 *  - the first upload's parts take every socket and the later three sit in the
 *    queue having sent zero bytes. A queued XHR fires no `upload.progress`
 *    events, so their bars legitimately read 0% — which is exactly the reported
 *    symptom (1%, 0%, 0%, 0%);
 *  - a part that fails and retries re-enters the browser queue BEHIND the other
 *    ~14 requests, so per-part retry — the whole point of the retry loop — stops
 *    being fast;
 *  - the engine's own scheduling decisions become advisory. It thinks 20 parts
 *    are moving; the socket pool decides which 6 actually are.
 *
 * Note what this does NOT fix, because it is easy to overclaim: the uplink is
 * one pipe and its bandwidth is shared no matter who queues the requests. Four
 * large files still take about as long IN TOTAL as they did. What changes is
 * that the wait is SHARED — all four bars advance together instead of three
 * sitting at zero — retries are prompt, and the engine's concurrency is real
 * rather than a number the connection pool overrides.
 *
 * FAIRNESS IS THE POINT, NOT JUST THE CAP. A plain FIFO semaphore would
 * reproduce the bug almost exactly: the first upload's five workers queue
 * first, so they win every slot, and the other three uploads stay at 0% until
 * it finishes. So slots are handed out MAX-MIN FAIR across lanes — one lane per
 * in-flight upload. The waiter picked next is always one belonging to the lane
 * currently holding the FEWEST slots, ties broken by arrival order. With a
 * budget of 5 and four uploads that settles at 2/1/1/1 and rotates as parts
 * finish: no upload is ever starved to zero while another holds two or more.
 * With ONE upload the rule is vacuous and it takes all five slots, so a single
 * upload is not slowed down at all.
 *
 * No DOM and no Node APIs beyond `AbortSignal`, so this imports cleanly into a
 * client component and a `node`-env vitest file alike.
 */
import { MAX_CONCURRENT_PARTS } from "@/lib/upload/part-plan";

/** A held slot. `release` is idempotent — releasing twice cannot inflate the budget. */
export type PartSlot = { release: () => void };

type Waiter = {
  lane: PartBudgetLane;
  /**
   * Hand this waiter its slot. Returns false if the waiter already settled
   * (it aborted while queued), which tells the pump to put the slot back.
   */
  grant: (slot: PartSlot) => boolean;
};

/**
 * One upload's share of the budget.
 *
 * A lane exists so the scheduler can tell "the same upload asking for a sixth
 * slot" apart from "a different upload asking for its first" — which is the
 * entire difference between the starving FIFO and the fair rotation.
 */
export class PartBudgetLane {
  /** Slots this lane currently holds. Maintained by the owning budget. @internal */
  held = 0;

  /**
   * The budget's grant counter the last time this lane won a slot; -1 until it
   * ever has. It is the ROTATION half of the scheduler — see `pump`. @internal
   */
  lastGrant = -1;

  constructor(private readonly budget: PartBudget) {}

  /**
   * Wait for a slot.
   *
   * Resolves `null` — never rejects — if `signal` fires before or while
   * queued. A waiter that aborts is removed from the queue immediately and
   * NEVER consumes a slot, so cancelling an upload whose parts are all still
   * queued neither delays the abort nor strands capacity. Resolving instead of
   * rejecting keeps this module free of any dependency on the engine's
   * `UploadCancelledError`, which would otherwise be a circular import.
   */
  acquire(signal?: AbortSignal): Promise<PartSlot | null> {
    return this.budget.enqueue(this, signal);
  }
}

export class PartBudget {
  /** Simultaneous part PUTs allowed across every lane combined. */
  readonly limit: number;

  private held = 0;
  private waiters: Waiter[] = [];
  private grants = 0;

  constructor(limit: number) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error(`PartBudget: limit must be a positive integer (got ${limit})`);
    }
    this.limit = limit;
  }

  /** Slots currently held across all lanes. Test/diagnostic surface. */
  get inFlight(): number {
    return this.held;
  }

  /** Waiters currently queued across all lanes. Test/diagnostic surface. */
  get queued(): number {
    return this.waiters.length;
  }

  /** Open a lane for one upload. */
  openLane(): PartBudgetLane {
    return new PartBudgetLane(this);
  }

  /** @internal — use `PartBudgetLane.acquire`. */
  enqueue(lane: PartBudgetLane, signal?: AbortSignal): Promise<PartSlot | null> {
    if (signal?.aborted) return Promise.resolve(null);

    return new Promise<PartSlot | null>((resolve) => {
      let settled = false;
      const finish = (slot: PartSlot | null): boolean => {
        if (settled) return false;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        resolve(slot);
        return true;
      };
      const onAbort = () => {
        const i = this.waiters.indexOf(waiter);
        if (i >= 0) this.waiters.splice(i, 1);
        finish(null);
      };
      const waiter: Waiter = { lane, grant: finish };

      signal?.addEventListener("abort", onAbort);
      this.waiters.push(waiter);
      this.pump();
    });
  }

  /**
   * Hand out every free slot, max-min fair with round-robin tie-breaking.
   *
   * The waiter chosen is the one whose lane sorts smallest on
   * `(held, lastGrant)`:
   *
   *  - HELD FIRST is max-min fairness — a lane sitting on zero slots always
   *    outranks one already transferring.
   *  - LAST-GRANT SECOND is what makes the tie-break rotate, and it is not
   *    cosmetic. Breaking ties by arrival order instead looks fair for one
   *    round and then isn't: with a budget of 5 and four uploads, someone must
   *    hold 2, and under FIFO it is always the upload whose workers queued
   *    first — measured, that upload finished all 10 of its parts while the
   *    others had managed 3. Least-recently-granted rotates which lane gets the
   *    spare slot, which is what actually equalises them.
   *  - `lastGrant` starts at -1, so a brand-new upload outranks every
   *    established one at equal `held`. A file dragged in late starts moving on
   *    the next part completion rather than at the end of the queue.
   *
   * Waiters are scanned in arrival order with a STRICT `<`, so two waiters from
   * the SAME lane (identical key) stay FIFO relative to each other.
   */
  private pump(): void {
    while (this.held < this.limit && this.waiters.length > 0) {
      let best = 0;
      for (let i = 1; i < this.waiters.length; i++) {
        const a = this.waiters[i].lane;
        const b = this.waiters[best].lane;
        if (a.held < b.held || (a.held === b.held && a.lastGrant < b.lastGrant)) best = i;
      }
      const [waiter] = this.waiters.splice(best, 1);
      const lane = waiter.lane;

      this.held++;
      lane.held++;
      lane.lastGrant = this.grants++;

      let released = false;
      const granted = waiter.grant({
        release: () => {
          if (released) return;
          released = true;
          this.held--;
          lane.held--;
          this.pump();
        },
      });

      // Defensive: a waiter that settled between selection and grant (it would
      // have had to remove itself from `waiters` synchronously, so this is
      // unreachable today) must not take the slot to the grave with it.
      if (!granted) {
        this.held--;
        lane.held--;
      }
    }
  }
}

/**
 * THE budget every upload in this tab shares.
 *
 * Module-level on purpose: the resource being rationed — sockets to the S3
 * origin — is per-document, so the rationing has to be per-document too. Any
 * per-upload instance would reintroduce the exact bug this file fixes.
 * Injectable via `UploadDeps.budget` for tests.
 */
export const partBudget = new PartBudget(MAX_CONCURRENT_PARTS);
