/**
 * Tests for lib/alerts/synthetic-health.ts — the alert-pipeline self-test probe.
 *
 * The bug these pin: the probe filed its heartbeat as an alert and never closed
 * it, so "the alert system is healthy" sat in the admin feed as a permanently
 * UNRESOLVED row — 2,928 occurrences, open since 2026-05-27. A healthy tick
 * must now leave no unresolved row, WITHOUT the probe ever being able to mark a
 * broken pipeline healthy.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock, recordAlertMock } = vi.hoisted(() => ({
  prismaMock: { systemAlert: { updateMany: vi.fn() } },
  recordAlertMock: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("../record", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../record")>();
  return { ...actual, recordAlert: recordAlertMock };
});

import {
  runSyntheticAlertHealth,
  SYNTHETIC_PROBE_FINGERPRINT,
  SYNTHETIC_PROBE_RESOLVED_BY,
} from "../synthetic-health";

interface UpdateManyArg {
  where: { fingerprint: string; lastSeenAt: { gte: Date } };
  data: { resolvedAt: Date; resolvedBy: string; reopenCount: number };
}

function updateArg(): UpdateManyArg {
  return prismaMock.systemAlert.updateMany.mock.calls[0][0] as UpdateManyArg;
}

describe("runSyntheticAlertHealth", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    recordAlertMock.mockResolvedValue(undefined);
    prismaMock.systemAlert.updateMany.mockResolvedValue({ count: 1 });
  });

  it("still records the tick through recordAlert (the pipeline under test)", async () => {
    await runSyntheticAlertHealth();
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    const input = recordAlertMock.mock.calls[0][0] as {
      severity: string;
      context: { synthetic: boolean };
    };
    expect(input.severity).toBe("INFO");
    expect(input.context.synthetic).toBe(true);
  });

  it("closes its own row after a tick, so a healthy probe leaves nothing unresolved", async () => {
    await runSyntheticAlertHealth();
    expect(prismaMock.systemAlert.updateMany).toHaveBeenCalledTimes(1);
    const arg = updateArg();
    expect(arg.where.fingerprint).toBe(SYNTHETIC_PROBE_FINGERPRINT);
    expect(arg.data.resolvedAt).toBeInstanceOf(Date);
    expect(arg.data.resolvedBy).toBe(SYNTHETIC_PROBE_RESOLVED_BY);
  });

  it("resets reopenCount so the heartbeat never grows a 'reopened ×N' badge", async () => {
    // recordAlert's ON CONFLICT bumps reopenCount every time it reopens a
    // resolved row — which, now that the probe closes itself, is every tick.
    await runSyntheticAlertHealth();
    expect(updateArg().data.reopenCount).toBe(0);
  });

  it("only closes the row when THIS tick's write actually landed", async () => {
    // The whole safety property: the close is gated on lastSeenAt having
    // advanced to (about) now. recordAlert swallows its own failures, so
    // without this predicate a dropped write would still be reported healthy.
    const before = Date.now();
    await runSyntheticAlertHealth();
    const gate = updateArg().where.lastSeenAt.gte;
    expect(gate).toBeInstanceOf(Date);
    // Tolerance is generous enough for clock skew...
    expect(gate.getTime()).toBeLessThanOrEqual(before);
    // ...and far tighter than the 30-minute probe cadence, so a genuinely
    // stale row (>= one missed tick) can never satisfy it.
    expect(before - gate.getTime()).toBeLessThan(30 * 60 * 1000);
  });

  it("leaves the row untouched when the write did not land (0 rows matched)", async () => {
    prismaMock.systemAlert.updateMany.mockResolvedValue({ count: 0 });
    await expect(runSyntheticAlertHealth()).resolves.toBeUndefined();
  });

  it("never throws when the self-resolve query fails", async () => {
    prismaMock.systemAlert.updateMany.mockRejectedValue(new Error("db down"));
    await expect(runSyntheticAlertHealth()).resolves.toBeUndefined();
  });
});
