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
