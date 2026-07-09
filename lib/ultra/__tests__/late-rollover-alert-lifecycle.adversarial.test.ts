/**
 * lib/ultra/__tests__/late-rollover-alert-lifecycle.adversarial.test.ts
 *
 * Inc 5b (D2 + D3) — the LATE-backlog alert LIFECYCLE, not just the first fire.
 *
 * D2: `fireBacklogAlerts` must run on EVERY sweep tick, even when there are NO
 *     fresh candidates (every backlog row already marked LATE). The old early
 *     return bailed before it, so a transient `recordAlert` failure on the
 *     marking tick was NEVER retried and the backlog went permanently unalerted.
 * D3: when a creator's backlog drops BELOW threshold (including to ZERO, where
 *     the creator no longer appears in the LATE-row scan at all), the open
 *     ULTRA_LATE_BACKLOG alert is AUTO-RESOLVED so a later genuine backlog
 *     reopens as a fresh incident instead of being deduped against the stale one.
 *
 * The fake Prisma EVALUATES the where clause (it does not echo the query), so a
 * wrong fire/resolve predicate makes these fail.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const recordAlertMock = vi.hoisted(() => vi.fn());
const resolveAlertMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: recordAlertMock,
  resolveAlert: resolveAlertMock,
}));

interface FakeRow {
  id: string;
  userId: string;
  campaignId: string | null;
  scheduledAt: Date;
  videoId: string | null;
  isLate: boolean;
  ultraScriptDroppedAt: Date | null;
  status: string;
}

const store = vi.hoisted(() => ({
  rows: [] as FakeRow[],
  assignments: [] as { creatorUserId: string; vaUserId: string }[],
  profiles: [] as { vaUserId: string; timezone: string }[],
  /** entityIds of creators with an OPEN ULTRA_LATE_BACKLOG alert. */
  openAlertCreators: [] as string[],
}));

function inList(v: unknown, clause: unknown): boolean {
  if (clause && typeof clause === "object" && "in" in (clause as object)) {
    return (clause as { in: unknown[] }).in.includes(v);
  }
  return v === clause;
}

function matchesRow(row: FakeRow, where: Record<string, unknown>): boolean {
  for (const [key, cond] of Object.entries(where)) {
    if (key === "ultraScriptDroppedAt") {
      if (row.ultraScriptDroppedAt == null) return false;
    } else if (key === "videoId") {
      if (cond === null && row.videoId != null) return false;
    } else if (key === "isLate") {
      if (row.isLate !== cond) return false;
    } else if (key === "status") {
      if (row.status !== cond) return false;
    } else if (key === "scheduledAt") {
      const c = cond as { lt?: Date };
      if (c.lt && !(row.scheduledAt.getTime() < c.lt.getTime())) return false;
    } else if (key === "id") {
      if (!inList(row.id, cond)) return false;
    }
  }
  return true;
}

vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: {
      findMany: vi.fn(async (args: { where: Record<string, unknown> }) =>
        store.rows.filter((r) => matchesRow(r, args.where)).map((r) => ({ ...r })),
      ),
      updateMany: vi.fn(
        async (args: { where: { id: { in: string[] } }; data: { isLate: boolean } }) => {
          const ids = new Set(args.where.id.in);
          let count = 0;
          for (const r of store.rows) {
            if (ids.has(r.id)) {
              r.isLate = args.data.isLate;
              count += 1;
            }
          }
          return { count };
        },
      ),
    },
    vaAssignment: {
      findMany: vi.fn(async (args: { where: { creatorUserId: { in: string[] } } }) =>
        store.assignments.filter((a) => args.where.creatorUserId.in.includes(a.creatorUserId)),
      ),
    },
    vaProfile: {
      findMany: vi.fn(async (args: { where: { vaUserId: { in: string[] } } }) =>
        store.profiles.filter((p) => args.where.vaUserId.in.includes(p.vaUserId)),
      ),
    },
    systemAlert: {
      findMany: vi.fn(async () =>
        store.openAlertCreators.map((entityId) => ({ entityId })),
      ),
    },
  },
}));

import { runUltraLateRollover } from "@/lib/ultra/late-rollover";

const PACIFIC = "America/Los_Angeles";

function reset(): void {
  store.rows = [];
  store.assignments = [];
  store.profiles = [];
  store.openAlertCreators = [];
  recordAlertMock.mockClear();
  recordAlertMock.mockResolvedValue(undefined);
  resolveAlertMock.mockClear();
  resolveAlertMock.mockResolvedValue(1);
}
beforeEach(reset);

function pacific(...creatorIds: string[]): void {
  store.profiles = [{ vaUserId: "va-1", timezone: PACIFIC }];
  store.assignments = creatorIds.map((c) => ({ creatorUserId: c, vaUserId: "va-1" }));
}

/** A row that is ALREADY marked LATE (past a prior tick). */
function alreadyLate(id: string, userId: string, scheduledAt: string): FakeRow {
  return {
    id,
    userId,
    campaignId: "camp-1",
    scheduledAt: new Date(scheduledAt),
    videoId: null,
    isLate: true,
    ultraScriptDroppedAt: new Date(scheduledAt),
    status: "SCHEDULED",
  };
}

const NOW = new Date("2026-06-20T15:00:00.000Z");

describe("D2 — fireBacklogAlerts runs on EVERY tick (no fresh candidates)", () => {
  it("fires the alert when the whole backlog is ALREADY late (candidates == 0)", async () => {
    pacific("creator-1");
    store.rows = [
      alreadyLate("a", "creator-1", "2026-06-15T18:00:00.000Z"),
      alreadyLate("b", "creator-1", "2026-06-16T18:00:00.000Z"),
      alreadyLate("c", "creator-1", "2026-06-17T18:00:00.000Z"),
    ];

    const summary = await runUltraLateRollover(NOW);

    // No fresh candidates were marked this tick...
    expect(summary.inspected).toBe(0);
    expect(summary.markedLate).toBe(0);
    // ...but the alert STILL fired (the D2 regression: the old early-return
    // bailed here and never re-evaluated the backlog).
    expect(summary.alertsFired).toBe(1);
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    expect(recordAlertMock.mock.calls[0][0].entityId).toBe("creator-1");
    expect(recordAlertMock.mock.calls[0][0].context.count).toBe(3);
  });

  it("a transient recordAlert failure on tick 1 is RETRIED and fires on tick 2", async () => {
    pacific("creator-1");
    store.rows = [
      alreadyLate("a", "creator-1", "2026-06-15T18:00:00.000Z"),
      alreadyLate("b", "creator-1", "2026-06-16T18:00:00.000Z"),
      alreadyLate("c", "creator-1", "2026-06-17T18:00:00.000Z"),
    ];

    // Tick 1: recordAlert throws → the whole sweep rejects, the alert is LOST.
    recordAlertMock.mockRejectedValueOnce(new Error("db blip"));
    await expect(runUltraLateRollover(NOW)).rejects.toThrow("db blip");

    // Tick 2 (still no fresh candidates): fireBacklogAlerts runs AGAIN and the
    // alert finally lands. Under the old early-return this backlog stayed
    // permanently unalerted.
    const summary = await runUltraLateRollover(new Date("2026-06-20T15:05:00.000Z"));
    expect(summary.alertsFired).toBe(1);
    expect(recordAlertMock).toHaveBeenCalledTimes(2);
  });
});

describe("D3 — auto-resolve on recovery + reopen", () => {
  it("resolves the open alert exactly once when the backlog drops BELOW threshold", async () => {
    pacific("creator-1");
    store.openAlertCreators = ["creator-1"];
    // Only 2 LATE rows now — below the threshold of 3.
    store.rows = [
      alreadyLate("a", "creator-1", "2026-06-15T18:00:00.000Z"),
      alreadyLate("b", "creator-1", "2026-06-16T18:00:00.000Z"),
    ];

    const summary = await runUltraLateRollover(NOW);

    expect(summary.alertsFired).toBe(0);
    expect(recordAlertMock).not.toHaveBeenCalled();
    expect(resolveAlertMock).toHaveBeenCalledTimes(1);
    const arg = resolveAlertMock.mock.calls[0][0];
    expect(arg.entityType).toBe("user");
    expect(arg.entityId).toBe("creator-1");
    expect(arg.code).toBe("ULTRA_LATE_BACKLOG");
  });

  it("resolves a creator recovered to ZERO (absent from the LATE scan entirely)", async () => {
    pacific("creator-1");
    store.openAlertCreators = ["creator-1"];
    store.rows = []; // fully recovered — no LATE rows at all

    const summary = await runUltraLateRollover(NOW);

    expect(summary.alertsFired).toBe(0);
    expect(recordAlertMock).not.toHaveBeenCalled();
    // The creator never appears in byCreator, yet the stale open alert is closed.
    expect(resolveAlertMock).toHaveBeenCalledTimes(1);
    expect(resolveAlertMock.mock.calls[0][0].entityId).toBe("creator-1");
  });

  it("does NOT resolve a creator still AT/above threshold (keeps the open incident)", async () => {
    pacific("creator-1");
    store.openAlertCreators = ["creator-1"];
    store.rows = [
      alreadyLate("a", "creator-1", "2026-06-15T18:00:00.000Z"),
      alreadyLate("b", "creator-1", "2026-06-16T18:00:00.000Z"),
      alreadyLate("c", "creator-1", "2026-06-17T18:00:00.000Z"),
    ];

    await runUltraLateRollover(NOW);

    expect(recordAlertMock).toHaveBeenCalledTimes(1); // still firing
    expect(resolveAlertMock).not.toHaveBeenCalled(); // NOT resolved
  });

  it("a backlog back above threshold FIRES again (reopen delegated to recordAlert) — never silently deduped", async () => {
    pacific("creator-1");
    // The prior incident was already resolved, so there is NO open row now.
    store.openAlertCreators = [];
    store.rows = [
      alreadyLate("a", "creator-1", "2026-06-15T18:00:00.000Z"),
      alreadyLate("b", "creator-1", "2026-06-16T18:00:00.000Z"),
      alreadyLate("c", "creator-1", "2026-06-17T18:00:00.000Z"),
    ];

    const summary = await runUltraLateRollover(NOW);

    // recordAlert IS invoked (its ON CONFLICT clears resolvedAt + bumps
    // reopenCount, so the resolved row reopens rather than being deduped away).
    expect(summary.alertsFired).toBe(1);
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    expect(resolveAlertMock).not.toHaveBeenCalled();
  });

  it("scopes fire vs resolve INDEPENDENTLY per creator (A fires, B resolves)", async () => {
    pacific("creator-A", "creator-B");
    store.openAlertCreators = ["creator-B"]; // B had an open alert
    store.rows = [
      alreadyLate("a1", "creator-A", "2026-06-15T18:00:00.000Z"),
      alreadyLate("a2", "creator-A", "2026-06-16T18:00:00.000Z"),
      alreadyLate("a3", "creator-A", "2026-06-17T18:00:00.000Z"),
      // creator-B recovered to 1 (below threshold).
      alreadyLate("b1", "creator-B", "2026-06-18T18:00:00.000Z"),
    ];

    const summary = await runUltraLateRollover(NOW);

    expect(summary.alertsFired).toBe(1);
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    expect(recordAlertMock.mock.calls[0][0].entityId).toBe("creator-A");
    expect(resolveAlertMock).toHaveBeenCalledTimes(1);
    expect(resolveAlertMock.mock.calls[0][0].entityId).toBe("creator-B");
  });

  it("does NOT resolve when there is no open alert to close (below threshold, no incident)", async () => {
    pacific("creator-1");
    store.openAlertCreators = []; // no open incident
    store.rows = [alreadyLate("a", "creator-1", "2026-06-15T18:00:00.000Z")];

    await runUltraLateRollover(NOW);

    expect(recordAlertMock).not.toHaveBeenCalled();
    expect(resolveAlertMock).not.toHaveBeenCalled();
  });
});
