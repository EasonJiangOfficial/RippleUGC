/**
 * Unit tests for runAlertRollup (lib/alerts/rollup.ts) — focused on the delta
 * math + IDEMPOTENCY: a never-rolled alert is baselined (cursor set, 0 added);
 * a changed alert folds only the DELTA into the bucket + advances the cursor in
 * one transaction; an unchanged alert (cursor == count) rolls nothing.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFindMany = vi.hoisted(() => vi.fn());
const mockUpdate = vi.hoisted(() => vi.fn());
const mockUpsert = vi.hoisted(() => vi.fn());
const mockTx = vi.hoisted(() => vi.fn(async (...ops: unknown[]) => ops[0]));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    systemAlert: {
      findMany: (...a: unknown[]) => mockFindMany(...a),
      update: (...a: unknown[]) => mockUpdate(...a),
    },
    alertRollup: {
      upsert: (...a: unknown[]) => mockUpsert(...a),
    },
    $transaction: (...a: unknown[]) => mockTx(...a),
  },
}));

import { runAlertRollup } from "../rollup";

const NOW = new Date("2026-07-02T14:37:00.000Z");

function alert(p: {
  fingerprint: string;
  occurrenceCount: number;
  lastRolledCount: number | null;
}) {
  return {
    source: "worker/publish-post",
    code: "PUBLISH_FAILED",
    fingerprint: p.fingerprint,
    occurrenceCount: p.occurrenceCount,
    lastRolledCount: p.lastRolledCount,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("runAlertRollup", () => {
  it("baselines a never-rolled alert: sets the cursor, adds nothing to a bucket", async () => {
    mockFindMany.mockResolvedValue([
      alert({ fingerprint: "fp1", occurrenceCount: 100, lastRolledCount: null }),
    ]);
    const r = await runAlertRollup(NOW);
    expect(r.baselined).toBe(1);
    expect(r.rolled).toBe(0);
    expect(r.addedOccurrences).toBe(0);
    expect(mockUpsert).not.toHaveBeenCalled();
    expect(mockUpdate).toHaveBeenCalledWith({
      where: { fingerprint: "fp1" },
      data: { lastRolledCount: 100 },
    });
  });

  it("folds only the DELTA into the current-hour bucket + advances the cursor", async () => {
    mockFindMany.mockResolvedValue([
      alert({ fingerprint: "fp2", occurrenceCount: 8, lastRolledCount: 5 }),
    ]);
    const r = await runAlertRollup(NOW);
    expect(r.rolled).toBe(1);
    expect(r.addedOccurrences).toBe(3);
    expect(mockTx).toHaveBeenCalledTimes(1);
    // Bucket upsert uses the current UTC hour "2026-07-02-14" and increments 3.
    const upsertArg = mockUpsert.mock.calls[0][0];
    expect(upsertArg.where.hourBucket_fingerprint).toEqual({
      hourBucket: "2026-07-02-14",
      fingerprint: "fp2",
    });
    expect(upsertArg.create.count).toBe(3);
    expect(upsertArg.update.count).toEqual({ increment: 3 });
    // Cursor advanced to the full occurrenceCount.
    expect(mockUpdate).toHaveBeenCalledWith({
      where: { fingerprint: "fp2" },
      data: { lastRolledCount: 8 },
    });
  });

  it("is idempotent: an unchanged alert (cursor == count) rolls nothing", async () => {
    mockFindMany.mockResolvedValue([
      alert({ fingerprint: "fp3", occurrenceCount: 8, lastRolledCount: 8 }),
    ]);
    const r = await runAlertRollup(NOW);
    expect(r.rolled).toBe(0);
    expect(r.baselined).toBe(0);
    expect(mockUpsert).not.toHaveBeenCalled();
    expect(mockTx).not.toHaveBeenCalled();
  });

  it("re-running after a roll adds 0 (cursor now equals count)", async () => {
    // First run: delta 3.
    mockFindMany.mockResolvedValueOnce([
      alert({ fingerprint: "fp4", occurrenceCount: 8, lastRolledCount: 5 }),
    ]);
    const first = await runAlertRollup(NOW);
    expect(first.addedOccurrences).toBe(3);

    // Second run: cursor is now 8 (advanced), count unchanged → delta 0.
    mockFindMany.mockResolvedValueOnce([
      alert({ fingerprint: "fp4", occurrenceCount: 8, lastRolledCount: 8 }),
    ]);
    const second = await runAlertRollup(NOW);
    expect(second.rolled).toBe(0);
    expect(second.addedOccurrences).toBe(0);
  });

  it("ignores a negative delta (cursor ahead of count, e.g. manual reset)", async () => {
    mockFindMany.mockResolvedValue([
      alert({ fingerprint: "fp5", occurrenceCount: 3, lastRolledCount: 10 }),
    ]);
    const r = await runAlertRollup(NOW);
    expect(r.rolled).toBe(0);
    expect(mockUpsert).not.toHaveBeenCalled();
  });
});

/**
 * Regression: production incident 2026-08-20 → 08-23 ("Alert rollup failed:
 * Invalid `prisma.systemAlert.update()` invocation ... PostgresError 57014
 * canceling statement due to statement timeout").
 *
 * The rollup loops one transaction per alert. Before this fix a SINGLE alert
 * whose write timed out threw straight out of `runAlertRollup`, so every alert
 * queued behind it was never rolled and the cron fired an ERROR alert on that
 * tick. During the nightly 03:00–06:00 UTC cron convoy the DB pool browns out
 * (siblings recorded `ECHECKOUTTIMEOUT ... in Transaction mode` in the same
 * minutes), so the run aborted repeatedly and the incident never cleared.
 *
 * A per-alert timeout must now SKIP that alert and keep going. Skipping is
 * safe because the cursor advance is transactional: an unrolled alert keeps
 * its old `lastRolledCount`, so the next tick re-folds the identical delta.
 */
describe("runAlertRollup — per-alert failure isolation", () => {
  const timeout = () =>
    Object.assign(
      new Error(
        "Invalid `prisma.systemAlert.update()` invocation\n" +
          'PostgresError { code: "57014", message: "canceling statement due to statement timeout" }',
      ),
      { code: "P2010" },
    );

  it("skips an alert whose write times out and still rolls the others", async () => {
    mockFindMany.mockResolvedValue([
      alert({ fingerprint: "ok-before", occurrenceCount: 8, lastRolledCount: 5 }),
      alert({ fingerprint: "times-out", occurrenceCount: 40, lastRolledCount: 10 }),
      alert({ fingerprint: "ok-after", occurrenceCount: 4, lastRolledCount: 1 }),
    ]);
    // Only the middle alert's transaction blows up.
    mockTx.mockImplementation(async (...args: unknown[]) => {
      const ops = args[0];
      const upsertArg = mockUpsert.mock.calls.at(-1)?.[0];
      if (upsertArg?.where?.hourBucket_fingerprint?.fingerprint === "times-out") {
        throw timeout();
      }
      return ops;
    });

    const r = await runAlertRollup(NOW);

    // Before the fix this call REJECTED and nothing below ran.
    expect(r.failed).toBe(1);
    expect(r.rolled).toBe(2);
    // 3 from ok-before + 3 from ok-after. The 30 from times-out is NOT counted.
    expect(r.addedOccurrences).toBe(6);

    // The alert AFTER the failure must still have been processed — this is the
    // whole point: one bad row no longer starves the rest of the run.
    const rolledFingerprints = mockUpsert.mock.calls.map(
      (c) => c[0].where.hourBucket_fingerprint.fingerprint,
    );
    expect(rolledFingerprints).toContain("ok-after");

    // All three were ATTEMPTED — the loop did not bail out at the failure.
    expect(mockTx).toHaveBeenCalledTimes(3);
    // NOTE: we deliberately do NOT assert that systemAlert.update was never
    // called for "times-out". In the array form of $transaction, Prisma's
    // update() promise is CONSTRUCTED eagerly to build the batch, so the mock
    // records the call even though the transaction then aborts. The cursor's
    // safety is guaranteed by the transaction being atomic (the bucket
    // increment and the cursor advance commit together or not at all), not by
    // the call never being made.
  });

  it("still throws when EVERY alert fails — a total outage must page", async () => {
    mockFindMany.mockResolvedValue([
      alert({ fingerprint: "a", occurrenceCount: 8, lastRolledCount: 5 }),
      alert({ fingerprint: "b", occurrenceCount: 9, lastRolledCount: 5 }),
    ]);
    mockTx.mockImplementation(async () => {
      throw timeout();
    });

    await expect(runAlertRollup(NOW)).rejects.toThrow(/57014|statement timeout/);
  });

  it("a healthy run reports failed = 0", async () => {
    mockFindMany.mockResolvedValue([
      alert({ fingerprint: "h1", occurrenceCount: 8, lastRolledCount: 5 }),
    ]);
    mockTx.mockImplementation(async (...args: unknown[]) => args[0]);
    const r = await runAlertRollup(NOW);
    expect(r.failed).toBe(0);
    expect(r.rolled).toBe(1);
  });
});
