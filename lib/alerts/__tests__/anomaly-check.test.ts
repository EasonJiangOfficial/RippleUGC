/**
 * Tests for lib/alerts/anomaly-check.ts — the IO driver around the pure
 * anomaly detector.
 *
 * Covers the two health-sweep fixes that live in THIS file (the pure-function
 * halves are covered by anomaly-spike-exclusion.test.ts / anomaly.test.ts):
 *
 *   (8) SPIKE-input exclusion wiring: the driver queries which of this
 *       window's fingerprints already carry an open SystemAlert and folds
 *       `hasOpenAlert` onto the matching rollup rows BEFORE calling
 *       computeBaseline/detectAnomalies — end-to-end, a chronic already-open
 *       fingerprint must not trip a redundant ANOMALY_SPIKE.
 *   (3) ANOMALY_INFLUX auto-resolve: each INFLUX alert's entityId IS the
 *       completed-hour bucket key, so a PAST window's alert can never be
 *       re-evaluated (the next tick only ever looks at the NEW lastHour) and
 *       would stay open forever without this sweep. The driver must resolve
 *       every OPEN ANOMALY_INFLUX row whose entityId != the CURRENT lastHour,
 *       and must NOT touch the row for entityId === lastHour (still live).
 *
 * prisma + recordAlert + sendAnomalyAlert are mocked; computeFingerprint is
 * kept REAL (a pure sha256 helper), and the pure detector (./anomaly) runs
 * unmocked so these are genuine integration tests of the driver's wiring.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock, recordAlertMock, sendAnomalyAlertMock } = vi.hoisted(() => ({
  prismaMock: {
    alertRollup: { findMany: vi.fn() },
    systemAlert: { findMany: vi.fn(), updateMany: vi.fn() },
  },
  recordAlertMock: vi.fn(),
  sendAnomalyAlertMock: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

vi.mock("../record", async () => {
  const actual = await vi.importActual<typeof import("../record")>("../record");
  return { ...actual, recordAlert: recordAlertMock };
});

vi.mock("@/lib/email/admin-alerts", () => ({
  sendAnomalyAlert: sendAnomalyAlertMock,
}));

import { runAnomalyCheck } from "../anomaly-check";
import { ALERT_CODES, ALERT_SOURCES } from "../registry";
import { lastCompletedHourKey } from "../anomaly";

const NOW = new Date("2026-07-11T14:37:00.000Z");
const LAST = lastCompletedHourKey(NOW); // completed hour just before NOW

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.alertRollup.findMany.mockResolvedValue([]);
  prismaMock.systemAlert.findMany.mockResolvedValue([]);
  prismaMock.systemAlert.updateMany.mockResolvedValue({ count: 0 });
  recordAlertMock.mockResolvedValue(undefined);
  sendAnomalyAlertMock.mockResolvedValue(undefined);
});

describe("runAnomalyCheck — SPIKE-input exclusion wiring (health-sweep finding 8)", () => {
  it("does NOT fire ANOMALY_SPIKE for a source whose entire volume is an already-open fingerprint", async () => {
    // count=15: above SPIKE_ABS_MIN (10, so SPIKE would fire absent the
    // exclusion) but below INFLUX_ABS_MIN (25) so the (deliberately
    // unaffected) global INFLUX check doesn't also fire and confound this
    // SPIKE-focused assertion.
    prismaMock.alertRollup.findMany.mockResolvedValue([
      {
        hourBucket: LAST,
        source: "worker/drive-watch",
        code: "DRIVE_WATCH_STALLED",
        fingerprint: "chronic-fp",
        count: 15,
      },
    ]);
    // The chronic fingerprint already has its own open SystemAlert.
    prismaMock.systemAlert.findMany.mockImplementation(async (args: {
      where: { fingerprint?: { in: string[] }; resolvedAt?: null };
    }) => {
      if (args.where.resolvedAt === null) {
        return [{ fingerprint: "chronic-fp" }];
      }
      return [];
    });

    const result = await runAnomalyCheck(NOW);

    const spikeCalls = recordAlertMock.mock.calls.filter(
      (c) => c[0].code === ALERT_CODES.ANOMALY_SPIKE,
    );
    expect(spikeCalls).toHaveLength(0);
    expect(result.fired).toBe(0);
  });

  it("STILL fires ANOMALY_SPIKE when the SAME source's volume comes from a fingerprint with NO open alert", async () => {
    prismaMock.alertRollup.findMany.mockResolvedValue([
      {
        hourBucket: LAST,
        source: "worker/drive-watch",
        code: "DRIVE_WATCH_STALLED",
        fingerprint: "genuinely-new-fp",
        count: 200,
      },
    ]);
    // No open alert for this fingerprint (first-ever query returns nothing).
    prismaMock.systemAlert.findMany.mockResolvedValue([]);

    const result = await runAnomalyCheck(NOW);

    const spikeCalls = recordAlertMock.mock.calls.filter(
      (c) => c[0].code === ALERT_CODES.ANOMALY_SPIKE,
    );
    expect(spikeCalls).toHaveLength(1);
    expect(spikeCalls[0][0].entityId).toBe("worker/drive-watch");
    expect(result.fired).toBeGreaterThan(0);
  });

  it("queries systemAlert for open rows scoped to the fingerprints actually present in this window's rollups", async () => {
    prismaMock.alertRollup.findMany.mockResolvedValue([
      { hourBucket: LAST, source: "a", code: "X", fingerprint: "fp-a", count: 5 },
      { hourBucket: LAST, source: "b", code: "Y", fingerprint: "fp-b", count: 5 },
    ]);
    await runAnomalyCheck(NOW);

    const openQuery = prismaMock.systemAlert.findMany.mock.calls.find(
      (c) => c[0].where.resolvedAt === null,
    );
    expect(openQuery).toBeDefined();
    const fpIn = openQuery![0].where.fingerprint.in as string[];
    expect(new Set(fpIn)).toEqual(new Set(["fp-a", "fp-b"]));
  });
});

describe("runAnomalyCheck — ANOMALY_INFLUX auto-resolve (health-sweep finding 3)", () => {
  it("resolves every OPEN ANOMALY_INFLUX row whose window is NOT the current lastHour", async () => {
    await runAnomalyCheck(NOW);

    const influxResolve = prismaMock.systemAlert.updateMany.mock.calls.find(
      (c) =>
        c[0].where.code === ALERT_CODES.ANOMALY_INFLUX &&
        c[0].where.source === ALERT_SOURCES.INTERNAL_ANOMALY,
    );
    expect(influxResolve).toBeDefined();
    expect(influxResolve![0].where.resolvedAt).toBeNull();
    expect(influxResolve![0].where.entityId).toEqual({ not: LAST });
    expect(influxResolve![0].data.resolvedAt).toBeInstanceOf(Date);
  });

  it("does NOT touch the current lastHour's INFLUX row even while it is still open", async () => {
    // A real INFLUX condition fires for lastHour this tick.
    prismaMock.alertRollup.findMany.mockResolvedValue([
      { hourBucket: LAST, source: "a", code: "X", fingerprint: "fp-a", count: 40 },
    ]);
    await runAnomalyCheck(NOW);

    const influxResolve = prismaMock.systemAlert.updateMany.mock.calls.find(
      (c) => c[0].where.code === ALERT_CODES.ANOMALY_INFLUX,
    );
    expect(influxResolve).toBeDefined();
    // The exclusion is structural (entityId: { not: LAST }), so the currently
    // firing/open lastHour row is never targeted by this updateMany at all.
    expect(influxResolve![0].where.entityId).toEqual({ not: LAST });
  });

  it("the auto-resolve updateMany runs on every tick, even a healthy one with zero rollups", async () => {
    prismaMock.alertRollup.findMany.mockResolvedValue([]);
    const result = await runAnomalyCheck(NOW);
    expect(prismaMock.systemAlert.updateMany).toHaveBeenCalled();
    expect(result.scannedBuckets).toBe(0);
  });
});
