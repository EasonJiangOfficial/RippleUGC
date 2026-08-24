/**
 * Tests for the CLOSE half of the alert lifecycle:
 *   - `resolveAlert`'s new `quietForMs` flap guard + `excludeSeverities` backstop
 *     (lib/alerts/record.ts)
 *   - `resolveAlertClass` — closes a class across entityIds, which is the only
 *     shape that can retire a SUPERSEDED entity-scoped row (the yt-dlp pin case)
 *   - `noteAlertRecovery` — "the same path just succeeded" (lib/alerts/recovery.ts)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: { systemAlert: { updateMany: vi.fn() } },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("../throttle", () => ({ shouldRecordAlert: vi.fn() }));

import { resolveAlert, resolveAlertClass, computeFingerprint } from "../record";
import {
  noteAlertRecovery,
  __resetRecoveryThrottle,
  RECOVERY_QUIET_MS,
  RECOVERY_RESOLVED_BY_PREFIX,
} from "../recovery";
import { ALERT_CODES, ALERT_SOURCES } from "../registry";

type UpdateArg = {
  where: Record<string, unknown>;
  data: { resolvedAt: Date; resolvedBy: string };
};

function lastWhere(): Record<string, unknown> {
  const calls = prismaMock.systemAlert.updateMany.mock.calls;
  return (calls[calls.length - 1][0] as UpdateArg).where;
}

beforeEach(() => {
  vi.resetAllMocks();
  __resetRecoveryThrottle();
  prismaMock.systemAlert.updateMany.mockResolvedValue({ count: 1 });
});

describe("resolveAlert flap guard + severity backstop", () => {
  it("adds no lastSeenAt / severity filter when neither option is given", async () => {
    await resolveAlert({
      source: ALERT_SOURCES.CRON_CAPACITY_CHECK,
      code: ALERT_CODES.CAPACITY_NEAR_LIMIT,
    });
    const where = lastWhere();
    expect(where.lastSeenAt).toBeUndefined();
    expect(where.severity).toBeUndefined();
  });

  it("quietForMs restricts the update to rows that have not fired recently", async () => {
    const before = Date.now();
    await resolveAlert({
      source: ALERT_SOURCES.DRIVE_WATCH,
      code: ALERT_CODES.WORKER_JOB_FAILED,
      quietForMs: 60_000,
    });
    const cutoff = (lastWhere().lastSeenAt as { lt: Date }).lt;
    // Cutoff is `now - quietForMs`, so a row seen inside the last minute is
    // excluded — that is what stops a flapping class thrashing resolve/reopen.
    expect(cutoff.getTime()).toBeGreaterThanOrEqual(before - 60_000);
    expect(cutoff.getTime()).toBeLessThanOrEqual(Date.now() - 60_000 + 5_000);
  });

  it("excludeSeverities keeps the named severities out of the update", async () => {
    await resolveAlert({
      source: ALERT_SOURCES.WORKER_PROCESS,
      code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
      excludeSeverities: ["CRITICAL"],
    });
    expect(lastWhere().severity).toEqual({ notIn: ["CRITICAL"] });
  });
});

describe("resolveAlertClass", () => {
  it("matches on (source, code) rather than the fingerprint, so it reaches rows no call site can name", async () => {
    const count = await resolveAlertClass({
      source: ALERT_SOURCES.SCRAPE_CREATOR,
      code: ALERT_CODES.YT_DLP_PIN_STALE,
    });
    expect(count).toBe(1);
    const where = lastWhere();
    expect(where.source).toBe(ALERT_SOURCES.SCRAPE_CREATOR);
    expect(where.code).toBe(ALERT_CODES.YT_DLP_PIN_STALE);
    expect(where.resolvedAt).toBeNull();
    expect(where.fingerprint).toBeUndefined();
    expect(where.NOT).toBeUndefined();
  });

  it("exceptEntityId spares the still-true entity while retiring superseded ones", async () => {
    await resolveAlertClass({
      source: ALERT_SOURCES.SCRAPE_CREATOR,
      code: ALERT_CODES.YT_DLP_PIN_STALE,
      exceptEntityId: "2026.08.19",
    });
    expect(lastWhere().NOT).toEqual({ entityId: "2026.08.19" });
  });

  it("never throws when Prisma fails", async () => {
    prismaMock.systemAlert.updateMany.mockRejectedValue(new Error("db down"));
    await expect(
      resolveAlertClass({
        source: ALERT_SOURCES.SCRAPE_CREATOR,
        code: ALERT_CODES.YT_DLP_PIN_STALE,
      }),
    ).resolves.toBe(0);
  });
});

describe("noteAlertRecovery", () => {
  it("targets the same fingerprint recordAlert opens, quiet-guarded and never closing a CRITICAL", async () => {
    const count = await noteAlertRecovery({
      source: ALERT_SOURCES.DRIVE_WATCH,
      code: ALERT_CODES.WORKER_JOB_FAILED,
    });

    expect(count).toBe(1);
    const arg = prismaMock.systemAlert.updateMany.mock.calls[0][0] as UpdateArg;
    expect(arg.where.fingerprint).toBe(
      computeFingerprint(
        ALERT_SOURCES.DRIVE_WATCH,
        ALERT_CODES.WORKER_JOB_FAILED,
      ),
    );
    expect(arg.where.resolvedAt).toBeNull();
    // A success is INFERRED evidence — it must not retire a CRITICAL.
    expect(arg.where.severity).toEqual({ notIn: ["CRITICAL"] });
    // ...and must not fire on a row that is still actively failing.
    const cutoff = (arg.where.lastSeenAt as { lt: Date }).lt;
    expect(Date.now() - cutoff.getTime()).toBeGreaterThanOrEqual(
      RECOVERY_QUIET_MS - 5_000,
    );
    expect(arg.data.resolvedBy).toBe(
      `${RECOVERY_RESOLVED_BY_PREFIX}/${ALERT_SOURCES.DRIVE_WATCH}`,
    );
  });

  it("folds the entity pointer into the fingerprint like recordAlert does", async () => {
    await noteAlertRecovery({
      source: ALERT_SOURCES.TREND_INGEST,
      code: ALERT_CODES.WORKER_JOB_FAILED,
      entityType: "platform",
      entityId: "TIKTOK",
    });
    expect(lastWhere().fingerprint).toBe(
      computeFingerprint(
        ALERT_SOURCES.TREND_INGEST,
        ALERT_CODES.WORKER_JOB_FAILED,
        "platform",
        "TIKTOK",
      ),
    );
  });

  it("throttles repeats per fingerprint so a busy queue costs one query, not one per job", async () => {
    for (let i = 0; i < 50; i++) {
      await noteAlertRecovery({
        source: ALERT_SOURCES.PUBLISH_POST,
        code: ALERT_CODES.WORKER_JOB_FAILED,
      });
    }
    expect(prismaMock.systemAlert.updateMany).toHaveBeenCalledTimes(1);

    // A DIFFERENT fingerprint is not throttled by the first one.
    await noteAlertRecovery({
      source: ALERT_SOURCES.EMAIL_OUTBOX,
      code: ALERT_CODES.WORKER_JOB_FAILED,
    });
    expect(prismaMock.systemAlert.updateMany).toHaveBeenCalledTimes(2);
  });

  it("never throws when Prisma fails", async () => {
    prismaMock.systemAlert.updateMany.mockRejectedValue(new Error("db down"));
    await expect(
      noteAlertRecovery({
        source: ALERT_SOURCES.DRIVE_WATCH,
        code: ALERT_CODES.WORKER_JOB_FAILED,
      }),
    ).resolves.toBe(0);
  });
});
