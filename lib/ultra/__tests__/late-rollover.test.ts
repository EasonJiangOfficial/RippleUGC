/**
 * lib/ultra/__tests__/late-rollover.test.ts — Inc 5b LATE rollover + backlog.
 *
 * Realistic negative coverage (in-memory prisma-fake, no DB):
 *   - LATE is decided at the VA-tz day END, not UTC — a row is NOT marked before
 *     that boundary and IS marked after (DST-aware: PST vs PDT differ).
 *   - Rows with footage (videoId set) or already isLate are never re-marked.
 *   - The per-creator backlog alert fires ONLY at ≥3 LATE-unfilmed rows and its
 *     message carries the exact count + oldest age.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const recordAlertMock = vi.hoisted(() => vi.fn());
const resolveAlertMock = vi.hoisted(() => vi.fn(async () => 0));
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
      // { not: null }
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
        async (args: {
          where: { id: { in: string[] } };
          data: { isLate: boolean };
        }) => {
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
        store.assignments.filter((a) =>
          args.where.creatorUserId.in.includes(a.creatorUserId),
        ),
      ),
    },
    vaProfile: {
      findMany: vi.fn(async (args: { where: { vaUserId: { in: string[] } } }) =>
        store.profiles.filter((p) => args.where.vaUserId.in.includes(p.vaUserId)),
      ),
    },
    // D3: fireBacklogAlerts scans open ULTRA_LATE_BACKLOG alerts to auto-resolve
    // recovered creators. No open alerts in these fixtures → never resolves.
    systemAlert: {
      findMany: vi.fn(async () => []),
    },
  },
}));

import {
  runUltraLateRollover,
  isRowLate,
  endOfLocalDayUtc,
  formatAge,
} from "@/lib/ultra/late-rollover";

const PACIFIC = "America/Los_Angeles";

function reset(): void {
  store.rows = [];
  store.assignments = [];
  store.profiles = [];
  recordAlertMock.mockClear();
  resolveAlertMock.mockClear();
}

beforeEach(reset);

describe("endOfLocalDayUtc / isRowLate — VA-tz boundary (DST-aware)", () => {
  it("summer (PDT, UTC-7): end of the film day is 07:00 UTC next day", () => {
    // 13:00 PDT on 2026-06-15.
    const scheduledAt = new Date("2026-06-15T20:00:00.000Z");
    expect(endOfLocalDayUtc(scheduledAt, PACIFIC).toISOString()).toBe(
      "2026-06-16T07:00:00.000Z",
    );
    // One minute before the boundary → NOT late.
    expect(isRowLate(scheduledAt, new Date("2026-06-16T06:59:00.000Z"), PACIFIC)).toBe(
      false,
    );
    // At the boundary → late.
    expect(isRowLate(scheduledAt, new Date("2026-06-16T07:00:00.000Z"), PACIFIC)).toBe(
      true,
    );
  });

  it("winter (PST, UTC-8): 07:30 UTC is NOT yet the day end (off-by-one guard)", () => {
    // 12:00 PST on 2026-01-15. Day end = 2026-01-16 08:00 UTC (not 07:00).
    const scheduledAt = new Date("2026-01-15T20:00:00.000Z");
    expect(endOfLocalDayUtc(scheduledAt, PACIFIC).toISOString()).toBe(
      "2026-01-16T08:00:00.000Z",
    );
    // 07:30 UTC would be "past midnight" under a naive UTC-7 offset, but in PST
    // the day has NOT ended — must be false.
    expect(isRowLate(scheduledAt, new Date("2026-01-16T07:30:00.000Z"), PACIFIC)).toBe(
      false,
    );
    expect(isRowLate(scheduledAt, new Date("2026-01-16T08:00:00.000Z"), PACIFIC)).toBe(
      true,
    );
  });
});

describe("formatAge", () => {
  it("renders days, hours, minutes", () => {
    expect(formatAge(3 * 86_400_000 + 60_000)).toBe("3d");
    expect(formatAge(5 * 3_600_000)).toBe("5h");
    expect(formatAge(12 * 60_000)).toBe("12m");
    expect(formatAge(-5)).toBe("0m");
  });
});

describe("runUltraLateRollover — mark", () => {
  const NOW = new Date("2026-06-16T15:00:00.000Z"); // well past 2026-06-15 PDT day end

  function scriptRow(over: Partial<FakeRow>): FakeRow {
    return {
      id: `r-${Math.random().toString(36).slice(2)}`,
      userId: "creator-1",
      campaignId: "camp-1",
      scheduledAt: new Date("2026-06-15T20:00:00.000Z"), // 13:00 PDT Jun 15
      videoId: null,
      isLate: false,
      ultraScriptDroppedAt: new Date("2026-06-15T14:00:00.000Z"),
      status: "SCHEDULED",
      ...over,
    };
  }

  it("marks an unfilmed row LATE only after its VA-tz day has ended", async () => {
    store.profiles = [{ vaUserId: "va-1", timezone: PACIFIC }];
    store.assignments = [{ creatorUserId: "creator-1", vaUserId: "va-1" }];
    const late = scriptRow({ id: "late-1" });
    // A row scheduled TODAY (2026-06-16) whose Pacific day has NOT ended yet.
    const stillTodays = scriptRow({
      id: "today-1",
      scheduledAt: new Date("2026-06-16T18:00:00.000Z"), // 11:00 PDT Jun 16
    });
    store.rows = [late, stillTodays];

    const summary = await runUltraLateRollover(NOW);
    expect(summary.markedLate).toBe(1);
    expect(store.rows.find((r) => r.id === "late-1")!.isLate).toBe(true);
    // scheduledAt < now pre-filter excludes the future row entirely.
    expect(store.rows.find((r) => r.id === "today-1")!.isLate).toBe(false);
  });

  it("never marks a row that already has footage or is already LATE", async () => {
    store.profiles = [{ vaUserId: "va-1", timezone: PACIFIC }];
    store.assignments = [{ creatorUserId: "creator-1", vaUserId: "va-1" }];
    store.rows = [
      scriptRow({ id: "filled", videoId: "vid-1" }),
      scriptRow({ id: "already", isLate: true }),
    ];
    const summary = await runUltraLateRollover(NOW);
    expect(summary.markedLate).toBe(0);
    expect(recordAlertMock).not.toHaveBeenCalled();
  });

  it("falls back to the default Pacific tz when the creator has no VA profile", async () => {
    // No assignment / profile rows → DEFAULT_VA_TIMEZONE.
    store.rows = [scriptRow({ id: "no-va" })];
    const summary = await runUltraLateRollover(NOW);
    expect(summary.markedLate).toBe(1);
  });
});

describe("runUltraLateRollover — per-creator backlog alert", () => {
  const NOW = new Date("2026-06-18T15:00:00.000Z");

  function lateUnfilmed(id: string, userId: string, scheduledAt: string): FakeRow {
    return {
      id,
      userId,
      campaignId: "camp-1",
      scheduledAt: new Date(scheduledAt),
      videoId: null,
      isLate: false,
      ultraScriptDroppedAt: new Date(scheduledAt),
      status: "SCHEDULED",
    };
  }

  it("fires WARN at exactly 3 LATE-unfilmed rows, with count + oldest age", async () => {
    store.profiles = [{ vaUserId: "va-1", timezone: PACIFIC }];
    store.assignments = [{ creatorUserId: "creator-1", vaUserId: "va-1" }];
    store.rows = [
      lateUnfilmed("a", "creator-1", "2026-06-15T18:00:00.000Z"), // oldest
      lateUnfilmed("b", "creator-1", "2026-06-16T18:00:00.000Z"),
      lateUnfilmed("c", "creator-1", "2026-06-17T18:00:00.000Z"),
    ];

    const summary = await runUltraLateRollover(NOW);
    expect(summary.markedLate).toBe(3);
    expect(summary.alertsFired).toBe(1);
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    const call = recordAlertMock.mock.calls[0][0];
    expect(call.severity).toBe("WARN");
    expect(call.entityType).toBe("user");
    expect(call.entityId).toBe("creator-1");
    expect(call.context.count).toBe(3);
    expect(call.message).toContain("3 late unfilmed Ultra scripts");
    expect(call.message).toContain("creator-1");
    // Oldest = 2026-06-15 18:00 → ~3 days before NOW (2026-06-18 15:00).
    expect(call.message).toMatch(/oldest 2d|oldest 3d/);
  });

  it("does NOT fire below the threshold (2 rows)", async () => {
    store.profiles = [{ vaUserId: "va-1", timezone: PACIFIC }];
    store.assignments = [{ creatorUserId: "creator-1", vaUserId: "va-1" }];
    store.rows = [
      lateUnfilmed("a", "creator-1", "2026-06-15T18:00:00.000Z"),
      lateUnfilmed("b", "creator-1", "2026-06-16T18:00:00.000Z"),
    ];
    const summary = await runUltraLateRollover(NOW);
    expect(summary.markedLate).toBe(2);
    expect(summary.alertsFired).toBe(0);
    expect(recordAlertMock).not.toHaveBeenCalled();
  });

  it("scopes the backlog per creator — creator B with 2 does not alert, A with 3 does", async () => {
    store.profiles = [{ vaUserId: "va-1", timezone: PACIFIC }];
    store.assignments = [
      { creatorUserId: "creator-A", vaUserId: "va-1" },
      { creatorUserId: "creator-B", vaUserId: "va-1" },
    ];
    store.rows = [
      lateUnfilmed("a1", "creator-A", "2026-06-15T18:00:00.000Z"),
      lateUnfilmed("a2", "creator-A", "2026-06-16T18:00:00.000Z"),
      lateUnfilmed("a3", "creator-A", "2026-06-17T18:00:00.000Z"),
      lateUnfilmed("b1", "creator-B", "2026-06-16T18:00:00.000Z"),
      lateUnfilmed("b2", "creator-B", "2026-06-17T18:00:00.000Z"),
    ];
    const summary = await runUltraLateRollover(NOW);
    expect(summary.alertsFired).toBe(1);
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    expect(recordAlertMock.mock.calls[0][0].entityId).toBe("creator-A");
  });
});
