/**
 * Tests for lib/alerts/record.ts — resolveAlert (D3).
 *
 * Contract under test (mirrors recordAlert):
 *   - closes the row matched by the SAME (source, code[, entityType, entityId])
 *     fingerprint recordAlert uses, and ONLY while it is still open
 *     (`resolvedAt IS NULL`) — so it is idempotent;
 *   - stamps resolvedAt + resolvedBy (default `auto/<source>`);
 *   - NEVER throws (returns 0 on a Prisma failure);
 *   - returns the number of rows resolved.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    systemAlert: {
      updateMany: vi.fn(),
    },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("../throttle", () => ({ shouldRecordAlert: vi.fn() }));

import { resolveAlert, computeFingerprint } from "../record";
import { ALERT_CODES, ALERT_SOURCES } from "../registry";

beforeEach(() => {
  vi.resetAllMocks();
  prismaMock.systemAlert.updateMany.mockResolvedValue({ count: 1 });
});

describe("resolveAlert", () => {
  it("resolves ONLY the open row for the entity-scoped fingerprint, stamping resolvedAt + default resolvedBy", async () => {
    const count = await resolveAlert({
      source: ALERT_SOURCES.CRON_ULTRA_LATE_BACKLOG,
      code: ALERT_CODES.ULTRA_LATE_BACKLOG,
      entityType: "user",
      entityId: "creator-1",
    });

    expect(count).toBe(1);
    expect(prismaMock.systemAlert.updateMany).toHaveBeenCalledTimes(1);
    const arg = prismaMock.systemAlert.updateMany.mock.calls[0][0] as {
      where: { fingerprint: string; resolvedAt: null };
      data: { resolvedAt: Date; resolvedBy: string };
    };

    // Fingerprint MUST fold entityType+entityId so it targets the SAME row
    // recordAlert opened (never a different creator's incident).
    expect(arg.where.fingerprint).toBe(
      computeFingerprint(
        ALERT_SOURCES.CRON_ULTRA_LATE_BACKLOG,
        ALERT_CODES.ULTRA_LATE_BACKLOG,
        "user",
        "creator-1",
      ),
    );
    // Only-open filter → idempotent.
    expect(arg.where.resolvedAt).toBeNull();
    expect(arg.data.resolvedAt).toBeInstanceOf(Date);
    expect(arg.data.resolvedBy).toBe(`auto/${ALERT_SOURCES.CRON_ULTRA_LATE_BACKLOG}`);
  });

  it("honors a custom resolvedBy audit label", async () => {
    await resolveAlert({
      source: ALERT_SOURCES.CRON_ULTRA_LATE_BACKLOG,
      code: ALERT_CODES.ULTRA_LATE_BACKLOG,
      entityType: "user",
      entityId: "creator-2",
      resolvedBy: "cron/ultra-late-backlog",
    });
    const arg = prismaMock.systemAlert.updateMany.mock.calls[0][0] as {
      data: { resolvedBy: string };
    };
    expect(arg.data.resolvedBy).toBe("cron/ultra-late-backlog");
  });

  it("different creators resolve DISTINCT fingerprints (no cross-creator close)", async () => {
    await resolveAlert({
      source: ALERT_SOURCES.CRON_ULTRA_LATE_BACKLOG,
      code: ALERT_CODES.ULTRA_LATE_BACKLOG,
      entityType: "user",
      entityId: "creator-A",
    });
    await resolveAlert({
      source: ALERT_SOURCES.CRON_ULTRA_LATE_BACKLOG,
      code: ALERT_CODES.ULTRA_LATE_BACKLOG,
      entityType: "user",
      entityId: "creator-B",
    });
    const fpA = (prismaMock.systemAlert.updateMany.mock.calls[0][0] as { where: { fingerprint: string } })
      .where.fingerprint;
    const fpB = (prismaMock.systemAlert.updateMany.mock.calls[1][0] as { where: { fingerprint: string } })
      .where.fingerprint;
    expect(fpA).not.toBe(fpB);
  });

  it("returns 0 when there is no open incident (idempotent no-op)", async () => {
    prismaMock.systemAlert.updateMany.mockResolvedValue({ count: 0 });
    const count = await resolveAlert({
      source: ALERT_SOURCES.CRON_ULTRA_LATE_BACKLOG,
      code: ALERT_CODES.ULTRA_LATE_BACKLOG,
      entityType: "user",
      entityId: "creator-3",
    });
    expect(count).toBe(0);
  });

  it("NEVER throws — a Prisma failure is swallowed and returns 0", async () => {
    prismaMock.systemAlert.updateMany.mockRejectedValue(new Error("db down"));
    const count = await resolveAlert({
      source: ALERT_SOURCES.CRON_ULTRA_LATE_BACKLOG,
      code: ALERT_CODES.ULTRA_LATE_BACKLOG,
      entityType: "user",
      entityId: "creator-4",
    });
    expect(count).toBe(0);
  });
});
