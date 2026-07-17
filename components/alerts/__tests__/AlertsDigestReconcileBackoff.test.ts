/**
 * Round 7, finding 4 — the reconciliation backoff schedule must fire its reads
 * at the DOCUMENTED absolute offsets. The previous loop slept each array value
 * as a cumulative GAP, so `[0, 400, 1200]` fired the third read at 1600ms, not
 * the documented 1200ms. `reconcileWithBackoff` now treats the array as ABSOLUTE
 * offsets from the schedule start (sleeping the delta between consecutive
 * offsets), so code, doc, and tests agree.
 *
 * This is a pure unit test of `reconcileWithBackoff` — deliberately in its own
 * file with NO module mock, so it exercises the REAL exported
 * DIGEST_RECONCILE_BACKOFF_MS ([0, 400, 1200]).
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  reconcileWithBackoff,
  DIGEST_RECONCILE_BACKOFF_MS,
} from "@/components/alerts/useDigestMutationGuard";

describe("reconcileWithBackoff · absolute-offset schedule (round 7, finding 4)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("attempts reads at the DOCUMENTED absolute offsets [0, 400, 1200]ms — not the old cumulative-gap 1600ms", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const readTimes: number[] = [];
    const read = async () => {
      readTimes.push(Date.now());
      return true;
    };

    const p = reconcileWithBackoff(
      read,
      () => false,
      DIGEST_RECONCILE_BACKOFF_MS,
    );
    await vi.advanceTimersByTimeAsync(1200);
    await expect(p).resolves.toBe("converged");

    expect(readTimes).toEqual([0, 400, 1200]);
    // Regression guard against the cumulative-gap bug: the third read is NOT at
    // 1600ms.
    expect(readTimes[2]).not.toBe(1600);
  });

  it("sleeps the DELTA between consecutive offsets (a custom [0, 5, 15] fires at 0/5/15, not 0/5/20)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const readTimes: number[] = [];
    const read = async () => {
      readTimes.push(Date.now());
      return true;
    };

    const p = reconcileWithBackoff(read, () => false, [0, 5, 15]);
    await vi.advanceTimersByTimeAsync(15);
    await p;

    expect(readTimes).toEqual([0, 5, 15]);
  });

  it("returns 'converged' when at least one read applies, 'failed' when none do", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);

    const converged = reconcileWithBackoff(
      // second read applies, first + third don't — last-successful-read semantics
      (() => {
        let n = 0;
        return async () => {
          n += 1;
          return n === 2;
        };
      })(),
      () => false,
      [0, 5, 15],
    );
    await vi.advanceTimersByTimeAsync(15);
    await expect(converged).resolves.toBe("converged");

    const failed = reconcileWithBackoff(async () => false, () => false, [0, 5, 15]);
    await vi.advanceTimersByTimeAsync(15);
    await expect(failed).resolves.toBe("failed");
  });

  it("yields immediately with ZERO reads when shouldYield is already true", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    let reads = 0;
    const read = async () => {
      reads += 1;
      return true;
    };

    const p = reconcileWithBackoff(read, () => true, [0, 5, 15]);
    await vi.advanceTimersByTimeAsync(15);

    await expect(p).resolves.toBe("yielded");
    expect(reads).toBe(0);
  });
});
