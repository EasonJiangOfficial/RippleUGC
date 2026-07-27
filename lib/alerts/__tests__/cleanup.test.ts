/**
 * Tests for lib/alerts/cleanup.ts — runAlertCleanup.
 *
 * The cleanup function does two things:
 *   1. Per-severity TTL prune (INFO/WARN 30d, ERROR 90d, CRITICAL 180d only
 *      when resolved).
 *   2. Soft total-row cap — when count > 50k, trim oldest INFO/WARN by
 *      lastSeenAt asc.
 *
 * We mock prisma.systemAlert.deleteMany/count/findMany and verify the where
 * clauses + counts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    systemAlert: {
      deleteMany: vi.fn(),
      count: vi.fn(),
      findMany: vi.fn(),
      // runAlertCleanup now runs the staleness auto-resolve sweep first
      // (lib/alerts/auto-resolve.ts), which issues updateMany calls.
      updateMany: vi.fn(),
    },
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: prismaMock,
}));

import { runAlertCleanup } from "../cleanup";

interface DeleteManyCall {
  where: {
    severity: string;
    lastSeenAt?: { lt: Date };
    resolvedAt?: { not: null; lt: Date } | null;
    id?: { in: string[] };
  };
}

/** Get all deleteMany calls, indexed by severity (or id-batch). */
function deleteManyCallsBySeverity(): Record<string, DeleteManyCall> {
  const out: Record<string, DeleteManyCall> = {};
  for (const c of prismaMock.systemAlert.deleteMany.mock.calls) {
    const arg = c[0] as DeleteManyCall;
    const key =
      typeof arg.where.severity === "string"
        ? arg.where.severity
        : `id-batch-${Object.keys(out).length}`;
    out[key] = arg;
  }
  return out;
}

describe("runAlertCleanup", () => {
  const NOW = new Date("2026-06-01T00:00:00.000Z");
  const DAY = 24 * 60 * 60 * 1000;

  beforeEach(() => {
    vi.resetAllMocks();
    prismaMock.systemAlert.deleteMany.mockResolvedValue({ count: 0 });
    prismaMock.systemAlert.count.mockResolvedValue(0);
    prismaMock.systemAlert.findMany.mockResolvedValue([]);
    prismaMock.systemAlert.updateMany.mockResolvedValue({ count: 0 });
  });

  it("runs four per-severity TTL prune deleteMany calls (INFO, WARN, ERROR, CRITICAL)", async () => {
    await runAlertCleanup(NOW);
    const bySev = deleteManyCallsBySeverity();
    expect(bySev.INFO).toBeDefined();
    expect(bySev.WARN).toBeDefined();
    expect(bySev.ERROR).toBeDefined();
    expect(bySev.CRITICAL).toBeDefined();
  });

  it("INFO uses resolvedAt cutoff = NOW - 30 days (codex HIGH #8 — only resolved rows pruned)", async () => {
    await runAlertCleanup(NOW);
    const call = deleteManyCallsBySeverity().INFO;
    expect(call.where.severity).toBe("INFO");
    expect(call.where.resolvedAt).toEqual({
      not: null,
      lt: new Date(NOW.getTime() - 30 * DAY),
    });
    // CRITICAL: no lastSeenAt clause — that would delete still-open INFO alerts.
    expect(call.where.lastSeenAt).toBeUndefined();
  });

  it("WARN uses resolvedAt cutoff = NOW - 30 days (only resolved rows pruned)", async () => {
    await runAlertCleanup(NOW);
    const call = deleteManyCallsBySeverity().WARN;
    expect(call.where.severity).toBe("WARN");
    expect(call.where.resolvedAt).toEqual({
      not: null,
      lt: new Date(NOW.getTime() - 30 * DAY),
    });
    expect(call.where.lastSeenAt).toBeUndefined();
  });

  it("ERROR uses resolvedAt cutoff = NOW - 90 days (only resolved rows pruned)", async () => {
    await runAlertCleanup(NOW);
    const call = deleteManyCallsBySeverity().ERROR;
    expect(call.where.severity).toBe("ERROR");
    expect(call.where.resolvedAt).toEqual({
      not: null,
      lt: new Date(NOW.getTime() - 90 * DAY),
    });
    expect(call.where.lastSeenAt).toBeUndefined();
  });

  it("CRITICAL only deletes ROWS THAT ARE ALREADY RESOLVED past 180 days", async () => {
    await runAlertCleanup(NOW);
    const call = deleteManyCallsBySeverity().CRITICAL;
    expect(call.where.severity).toBe("CRITICAL");
    expect(call.where.resolvedAt).toEqual({
      not: null,
      lt: new Date(NOW.getTime() - 180 * DAY),
    });
    expect(call.where.lastSeenAt).toBeUndefined();
  });

  it("no severity prune ever deletes UNRESOLVED rows (codex HIGH #8)", async () => {
    await runAlertCleanup(NOW);
    for (const sev of ["INFO", "WARN", "ERROR", "CRITICAL"] as const) {
      const call = deleteManyCallsBySeverity()[sev];
      expect(call.where.resolvedAt).toBeDefined();
      // resolvedAt: { not: null, ... } guarantees only resolved rows match.
      const resolvedClause = call.where.resolvedAt as { not: null | Date };
      expect(resolvedClause.not).toBeNull();
    }
  });

  it("returns deletedByTtl as the sum of per-severity counts", async () => {
    prismaMock.systemAlert.deleteMany
      .mockResolvedValueOnce({ count: 3 }) // INFO
      .mockResolvedValueOnce({ count: 5 }) // WARN
      .mockResolvedValueOnce({ count: 7 }) // ERROR
      .mockResolvedValueOnce({ count: 2 }); // CRITICAL
    prismaMock.systemAlert.count.mockResolvedValue(100);

    const result = await runAlertCleanup(NOW);
    expect(result.deletedByTtl).toBe(3 + 5 + 7 + 2);
    expect(result.deletedByCap).toBe(0);
  });

  it("cap enforcement — count > MAX_TOTAL_ROWS (50k) triggers findMany + deleteMany", async () => {
    prismaMock.systemAlert.deleteMany.mockResolvedValue({ count: 0 });
    prismaMock.systemAlert.count.mockResolvedValue(50_100); // 100 over the cap
    prismaMock.systemAlert.findMany.mockResolvedValue(
      Array.from({ length: 100 }, (_, i) => ({ id: `id_${i}` })),
    );
    // The final id-batch deleteMany returns count 100.
    prismaMock.systemAlert.deleteMany.mockResolvedValueOnce({ count: 0 }); // INFO
    prismaMock.systemAlert.deleteMany.mockResolvedValueOnce({ count: 0 }); // WARN
    prismaMock.systemAlert.deleteMany.mockResolvedValueOnce({ count: 0 }); // ERROR
    prismaMock.systemAlert.deleteMany.mockResolvedValueOnce({ count: 0 }); // CRITICAL
    prismaMock.systemAlert.deleteMany.mockResolvedValueOnce({ count: 100 }); // id-batch

    const result = await runAlertCleanup(NOW);

    expect(prismaMock.systemAlert.findMany).toHaveBeenCalledTimes(1);
    const fmArg = prismaMock.systemAlert.findMany.mock.calls[0][0] as {
      where: { severity: { in: string[] }; resolvedAt: { not: null } };
      orderBy: { resolvedAt: string };
      take: number;
      select: { id: boolean };
    };
    expect(fmArg.where.severity).toEqual({ in: ["INFO", "WARN"] });
    // Cap trims oldest RESOLVED INFO/WARN — ordered by resolvedAt asc
    // (codex HIGH #8). Audit-evidence rows are protected.
    expect(fmArg.where.resolvedAt).toEqual({ not: null });
    expect(fmArg.orderBy.resolvedAt).toBe("asc");
    expect(fmArg.take).toBe(100); // overage
    expect(fmArg.select.id).toBe(true);

    expect(result.deletedByCap).toBe(100);
  });

  it("cap victims — `findMany` filter restricts severity to INFO/WARN (never ERROR or CRITICAL)", async () => {
    prismaMock.systemAlert.count.mockResolvedValue(60_000);
    prismaMock.systemAlert.findMany.mockResolvedValue([]);

    await runAlertCleanup(NOW);

    expect(prismaMock.systemAlert.findMany).toHaveBeenCalledTimes(1);
    const fmArg = prismaMock.systemAlert.findMany.mock.calls[0][0] as {
      where: { severity: { in: string[] } };
    };
    expect(fmArg.where.severity.in).toContain("INFO");
    expect(fmArg.where.severity.in).toContain("WARN");
    expect(fmArg.where.severity.in).not.toContain("ERROR");
    expect(fmArg.where.severity.in).not.toContain("CRITICAL");
  });

  it("cap enforcement — when no INFO/WARN candidates exist, no extra deleteMany is issued", async () => {
    prismaMock.systemAlert.count.mockResolvedValue(60_000);
    prismaMock.systemAlert.findMany.mockResolvedValue([]);

    await runAlertCleanup(NOW);

    // 4 TTL deleteManys + ZERO id-batch deleteMany (no victims found).
    expect(prismaMock.systemAlert.deleteMany).toHaveBeenCalledTimes(4);
  });

  it("cap enforcement — when count is at the cap (exactly 50k), no findMany call", async () => {
    prismaMock.systemAlert.count.mockResolvedValue(50_000);

    await runAlertCleanup(NOW);

    expect(prismaMock.systemAlert.findMany).not.toHaveBeenCalled();
  });

  it("cap enforcement — when count is under the cap, no findMany call", async () => {
    prismaMock.systemAlert.count.mockResolvedValue(100);

    await runAlertCleanup(NOW);

    expect(prismaMock.systemAlert.findMany).not.toHaveBeenCalled();
  });

  it("returns sane remaining count after cap deletion", async () => {
    prismaMock.systemAlert.deleteMany.mockResolvedValueOnce({ count: 0 }); // INFO
    prismaMock.systemAlert.deleteMany.mockResolvedValueOnce({ count: 0 }); // WARN
    prismaMock.systemAlert.deleteMany.mockResolvedValueOnce({ count: 0 }); // ERROR
    prismaMock.systemAlert.deleteMany.mockResolvedValueOnce({ count: 0 }); // CRITICAL
    prismaMock.systemAlert.count.mockResolvedValue(50_500);
    prismaMock.systemAlert.findMany.mockResolvedValue(
      Array.from({ length: 500 }, (_, i) => ({ id: `id_${i}` })),
    );
    prismaMock.systemAlert.deleteMany.mockResolvedValueOnce({ count: 500 }); // id-batch

    const result = await runAlertCleanup(NOW);
    expect(result.deletedByCap).toBe(500);
    expect(result.remaining).toBe(50_000); // 50500 - 500
  });

  it("returns remaining = count when no cap deletion fires", async () => {
    prismaMock.systemAlert.count.mockResolvedValue(123);
    const result = await runAlertCleanup(NOW);
    expect(result.remaining).toBe(123);
    expect(result.deletedByCap).toBe(0);
  });

  it("default `now` argument defaults to current time (smoke test — no throw)", async () => {
    await expect(runAlertCleanup()).resolves.toEqual(
      expect.objectContaining({
        deletedByTtl: expect.any(Number),
        deletedByCap: expect.any(Number),
        remaining: expect.any(Number),
      }),
    );
  });
});
