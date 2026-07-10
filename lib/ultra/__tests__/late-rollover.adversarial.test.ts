/**
 * lib/ultra/__tests__/late-rollover.adversarial.test.ts — Inc 5b merge-gate.
 *
 * INDEPENDENT adversarial coverage (merge gate, not the increment author). The
 * fake Prisma EVALUATES the where clause against stored rows (it does not echo
 * the query), so a wrong candidate predicate or a wrong updateMany target makes
 * these fail. Targets:
 *   - the candidate predicate excludes each disqualifier INDIVIDUALLY —
 *     PENDING_APPROVAL, PUBLISHING, videoId set, already-isLate — so a row that
 *     is NOT an open unfilmed SCHEDULED script is never flipped;
 *   - the VA-tz day-end boundary holds in a NON-Pacific zone (Asia/Tokyo) at
 *     23:59 vs 00:01 local, and falls back to Pacific when no VaProfile exists;
 *   - the per-creator backlog alert re-fires with a STABLE fingerprint when a
 *     NEW late row appears on a later tick (so the real recordAlert dedups into
 *     one row), and a quiet tick with no new candidates does not re-invoke it.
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
  /** entityIds of creators with an OPEN ULTRA_LATE_BACKLOG alert (D3). */
  openAlertCreators: [] as string[],
}));

function inList(v: unknown, clause: unknown): boolean {
  if (clause && typeof clause === "object" && "in" in (clause as object)) {
    return (clause as { in: unknown[] }).in.includes(v);
  }
  return v === clause;
}

/** Faithful (not echoing) application of the exact where fields the code uses. */
function matchesRow(row: FakeRow, where: Record<string, unknown>): boolean {
  for (const [key, cond] of Object.entries(where)) {
    if (key === "ultraScriptDroppedAt") {
      if (row.ultraScriptDroppedAt == null) return false; // { not: null }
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
      // TOCTOU-honoring: applies the FULL where clause (not just `id`), so a
      // row that changed shape between findMany and updateMany (e.g. filled
      // with a video and flipped to PENDING_APPROVAL) is excluded from the
      // write exactly like the real re-checked predicate would exclude it.
      updateMany: vi.fn(
        async (args: { where: Record<string, unknown>; data: { isLate: boolean } }) => {
          let count = 0;
          for (const r of store.rows) {
            if (matchesRow(r, args.where)) {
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
    // D3: open-alert scan for auto-resolve. `openAlertCreators` is empty here
    // (these fixtures never open an alert), so nothing is ever resolved.
    systemAlert: {
      findMany: vi.fn(async () =>
        store.openAlertCreators.map((entityId) => ({ entityId })),
      ),
    },
  },
}));

import {
  runUltraLateRollover,
  isRowLate,
  endOfLocalDayUtc,
} from "@/lib/ultra/late-rollover";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

const PACIFIC = "America/Los_Angeles";
const TOKYO = "Asia/Tokyo"; // UTC+9, no DST

function reset(): void {
  store.rows = [];
  store.assignments = [];
  store.profiles = [];
  store.openAlertCreators = [];
  recordAlertMock.mockClear();
  resolveAlertMock.mockClear();
}
beforeEach(reset);

// ─── Candidate predicate: each disqualifier excluded INDIVIDUALLY ────────────
describe("runUltraLateRollover — candidate predicate excludes each non-open row", () => {
  const NOW = new Date("2026-06-16T15:00:00.000Z"); // well past 2026-06-15 PDT day end

  function pacific(): void {
    store.profiles = [{ vaUserId: "va-1", timezone: PACIFIC }];
    store.assignments = [{ creatorUserId: "creator-1", vaUserId: "va-1" }];
  }
  function row(over: Partial<FakeRow>): FakeRow {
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

  it("does NOT mark a PENDING_APPROVAL row (status must be SCHEDULED)", async () => {
    pacific();
    store.rows = [row({ id: "pending", status: "PENDING_APPROVAL" })];
    const summary = await runUltraLateRollover(NOW);
    expect(summary.inspected).toBe(0);
    expect(summary.markedLate).toBe(0);
    expect(store.rows[0].isLate).toBe(false);
  });

  it("does NOT mark a PUBLISHING row (status must be SCHEDULED)", async () => {
    pacific();
    store.rows = [row({ id: "publishing", status: "PUBLISHING" })];
    const summary = await runUltraLateRollover(NOW);
    expect(summary.markedLate).toBe(0);
    expect(store.rows[0].isLate).toBe(false);
  });

  it("does NOT mark a row that already has footage (videoId set)", async () => {
    pacific();
    store.rows = [row({ id: "filled", videoId: "vid-1" })];
    const summary = await runUltraLateRollover(NOW);
    expect(summary.markedLate).toBe(0);
    expect(store.rows[0].isLate).toBe(false);
  });

  it("does NOT re-mark (or double-count) a row that is already isLate", async () => {
    pacific();
    store.rows = [row({ id: "already", isLate: true })];
    const summary = await runUltraLateRollover(NOW);
    expect(summary.inspected).toBe(0); // isLate:false pre-filter excludes it
    expect(summary.markedLate).toBe(0);
    expect(recordAlertMock).not.toHaveBeenCalled();
  });

  it("DOES mark the one genuinely open unfilmed SCHEDULED row among the decoys", async () => {
    pacific();
    store.rows = [
      row({ id: "pending", status: "PENDING_APPROVAL" }),
      row({ id: "publishing", status: "PUBLISHING" }),
      row({ id: "filled", videoId: "vid-1" }),
      row({ id: "already", isLate: true }),
      row({ id: "open" }), // the only real candidate
    ];
    const summary = await runUltraLateRollover(NOW);
    expect(summary.markedLate).toBe(1);
    expect(store.rows.find((r) => r.id === "open")!.isLate).toBe(true);
  });
});

// ─── VA-tz boundary in a non-default zone + missing-profile fallback ─────────
describe("endOfLocalDayUtc / isRowLate — non-Pacific zone (Asia/Tokyo, UTC+9)", () => {
  it("23:59 JST is NOT late, 00:01 JST IS late (day end = 15:00 UTC)", () => {
    // 10:00 JST on 2026-06-15 = 01:00 UTC. Tokyo day end = 2026-06-16 00:00 JST
    // = 2026-06-15 15:00 UTC.
    const scheduledAt = new Date("2026-06-15T01:00:00.000Z");
    expect(endOfLocalDayUtc(scheduledAt, TOKYO).toISOString()).toBe(
      "2026-06-15T15:00:00.000Z",
    );
    // 14:59 UTC = 23:59 JST (same day) → NOT late.
    expect(isRowLate(scheduledAt, new Date("2026-06-15T14:59:00.000Z"), TOKYO)).toBe(false);
    // 15:01 UTC = 00:01 JST next day → late.
    expect(isRowLate(scheduledAt, new Date("2026-06-15T15:01:00.000Z"), TOKYO)).toBe(true);
  });

  it("runUltraLateRollover honors the VA's Tokyo profile at the boundary", async () => {
    store.profiles = [{ vaUserId: "va-jp", timezone: TOKYO }];
    store.assignments = [{ creatorUserId: "creator-jp", vaUserId: "va-jp" }];
    const mk = () => ({
      id: "jp-1",
      userId: "creator-jp",
      campaignId: "camp-jp",
      scheduledAt: new Date("2026-06-15T01:00:00.000Z"), // 10:00 JST
      videoId: null,
      isLate: false,
      ultraScriptDroppedAt: new Date("2026-06-15T01:00:00.000Z"),
      status: "SCHEDULED",
    });

    // 23:59 JST — past scheduledAt (pre-filter passes) but day not yet ended.
    store.rows = [mk()];
    let summary = await runUltraLateRollover(new Date("2026-06-15T14:59:00.000Z"));
    expect(summary.inspected).toBe(1); // it WAS a candidate (scheduledAt < now)
    expect(summary.markedLate).toBe(0); // but the Tokyo day had not ended

    // 00:01 JST next day — now late.
    store.rows = [mk()];
    summary = await runUltraLateRollover(new Date("2026-06-15T15:01:00.000Z"));
    expect(summary.markedLate).toBe(1);
  });

  it("falls back to Pacific when the creator has NO VaProfile (default-tz boundary)", async () => {
    // No assignment/profile → DEFAULT_VA_TIMEZONE (Pacific). A row whose Pacific
    // day HAS ended is marked; one scheduled 'today' in Pacific is not.
    const mkNoVa = (id: string, scheduledAt: string) => ({
      id,
      userId: "creator-x",
      campaignId: "camp-x",
      scheduledAt: new Date(scheduledAt),
      videoId: null,
      isLate: false,
      ultraScriptDroppedAt: new Date(scheduledAt),
      status: "SCHEDULED",
    });
    // NOW = 2026-06-16 06:59 UTC = 2026-06-15 23:59 PDT — the Jun-15 Pacific day
    // ends at 2026-06-16 07:00 UTC, so a Jun-15 row is NOT yet late here.
    store.rows = [mkNoVa("pac", "2026-06-15T20:00:00.000Z")];
    let summary = await runUltraLateRollover(new Date("2026-06-16T06:59:00.000Z"));
    expect(summary.inspected).toBe(1);
    expect(summary.markedLate).toBe(0);

    // One minute later crosses the Pacific day end → late (proves the fallback
    // zone is Pacific, not UTC — under UTC it would have flipped hours earlier).
    store.rows = [mkNoVa("pac", "2026-06-15T20:00:00.000Z")];
    summary = await runUltraLateRollover(new Date("2026-06-16T07:00:00.000Z"));
    expect(summary.markedLate).toBe(1);
  });
});

// ─── Backlog alert: stable fingerprint across ticks + quiet-tick behavior ────
describe("runUltraLateRollover — backlog alert fingerprint across sweep ticks", () => {
  function late(id: string, userId: string, scheduledAt: string): FakeRow {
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

  it("re-fires with the SAME (source, code, entityType, entityId) when a NEW late row appears next tick", async () => {
    store.profiles = [{ vaUserId: "va-1", timezone: PACIFIC }];
    store.assignments = [{ creatorUserId: "creator-1", vaUserId: "va-1" }];

    // Tick 1: three late rows cross the threshold → alert (count 3).
    store.rows = [
      late("a", "creator-1", "2026-06-15T18:00:00.000Z"),
      late("b", "creator-1", "2026-06-16T18:00:00.000Z"),
      late("c", "creator-1", "2026-06-17T18:00:00.000Z"),
    ];
    const t1 = await runUltraLateRollover(new Date("2026-06-18T15:00:00.000Z"));
    expect(t1.markedLate).toBe(3);
    expect(t1.alertsFired).toBe(1);

    // Tick 2: a NEW 4th late row appears → fireBacklogAlerts runs again (count 4).
    store.rows.push(late("d", "creator-1", "2026-06-18T02:00:00.000Z"));
    const t2 = await runUltraLateRollover(new Date("2026-06-19T15:00:00.000Z"));
    expect(t2.markedLate).toBe(1); // only 'd' was newly flipped
    expect(t2.alertsFired).toBe(1);

    expect(recordAlertMock).toHaveBeenCalledTimes(2);
    const c1 = recordAlertMock.mock.calls[0][0];
    const c2 = recordAlertMock.mock.calls[1][0];
    // STABLE fingerprint fields → the real recordAlert folds both into ONE row.
    expect(c1.source).toBe(ALERT_SOURCES.CRON_ULTRA_LATE_BACKLOG);
    expect(c1.code).toBe(ALERT_CODES.ULTRA_LATE_BACKLOG);
    expect(c1.entityType).toBe("user");
    expect(c1.entityId).toBe("creator-1");
    expect(c2.source).toBe(c1.source);
    expect(c2.code).toBe(c1.code);
    expect(c2.entityType).toBe(c1.entityType);
    expect(c2.entityId).toBe(c1.entityId);
    // Count reflects the growing backlog (3 → 4), not a reset.
    expect(c1.context.count).toBe(3);
    expect(c2.context.count).toBe(4);
  });

  it("a quiet tick (no new candidates, backlog still ≥ threshold) RE-EVALUATES the alert (D2)", async () => {
    store.profiles = [{ vaUserId: "va-1", timezone: PACIFIC }];
    store.assignments = [{ creatorUserId: "creator-1", vaUserId: "va-1" }];
    store.rows = [
      late("a", "creator-1", "2026-06-15T18:00:00.000Z"),
      late("b", "creator-1", "2026-06-16T18:00:00.000Z"),
      late("c", "creator-1", "2026-06-17T18:00:00.000Z"),
    ];
    await runUltraLateRollover(new Date("2026-06-18T15:00:00.000Z"));
    expect(recordAlertMock).toHaveBeenCalledTimes(1);

    // D2 FIX: a second tick with the SAME rows (now all isLate:true) has NO fresh
    // candidates, but fireBacklogAlerts must STILL run so a transient recordAlert
    // failure gets retried. The old early-return bailed here and left a failed
    // alert permanently unretried. The de-dup that prevents SPAM lives INSIDE the
    // real recordAlert (fingerprint → occurrenceCount bump, one row), so at this
    // unit boundary (recordAlert mocked) the call correctly recurs.
    recordAlertMock.mockClear();
    const t2 = await runUltraLateRollover(new Date("2026-06-18T15:05:00.000Z"));
    expect(t2.inspected).toBe(0);
    expect(t2.alertsFired).toBe(1);
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    // Stable fingerprint fields → the real recordAlert folds this repeat into the
    // SAME still-open row (occurrenceCount++), never a new incident.
    const call = recordAlertMock.mock.calls[0][0];
    expect(call.source).toBe(ALERT_SOURCES.CRON_ULTRA_LATE_BACKLOG);
    expect(call.code).toBe(ALERT_CODES.ULTRA_LATE_BACKLOG);
    expect(call.entityId).toBe("creator-1");
  });

  it("does NOT fire at 2 late rows (threshold is 3)", async () => {
    store.profiles = [{ vaUserId: "va-1", timezone: PACIFIC }];
    store.assignments = [{ creatorUserId: "creator-1", vaUserId: "va-1" }];
    store.rows = [
      late("a", "creator-1", "2026-06-15T18:00:00.000Z"),
      late("b", "creator-1", "2026-06-16T18:00:00.000Z"),
    ];
    const summary = await runUltraLateRollover(new Date("2026-06-18T15:00:00.000Z"));
    expect(summary.markedLate).toBe(2);
    expect(summary.alertsFired).toBe(0);
    expect(recordAlertMock).not.toHaveBeenCalled();
  });
});
