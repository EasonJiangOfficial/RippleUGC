/**
 * THE EDITOR RELEASE-RATE ALERT — the two hazards this repo has already been
 * bitten by, asserted directly.
 *
 * ═══ HAZARD 1: AN ALERT THAT AUTO-RESOLVES WHILE THE SITUATION PERSISTS ════
 * A tracking alert here once cleared itself because its derived set happened to
 * be empty on one tick, not because the problem had gone. The test
 * "does NOT resolve an editor who is still over threshold" is that regression,
 * and it is written so that the naive implementation — `resolve everything not
 * in this tick's candidate set` — goes RED.
 *
 * ═══ HAZARD 2: RATE-MULTIPLYING LOOPS ═════════════════════════════════════
 * A reconciler here once issued 100 writes a tick for an answer of 0. So:
 * "fires ONCE per editor per window, not once per release" and "a tick with
 * nobody over threshold writes NOTHING" are both asserted on the recordAlert
 * spy's CALL COUNT, which is the one thing a call-count assertion is actually
 * the right tool for.
 *
 * ═══ AND THE OWNER'S EXPLICIT CONSTRAINT ══════════════════════════════════
 * "It must not fire for a new editor who releases their first job — one release
 * is information, a pattern is a signal." Asserted at 1 release AND at 2, so a
 * threshold quietly lowered to 1 or 2 fails.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

interface IssueRow {
  actorUserId: string;
  kind: string;
  createdAt: Date;
  reasonCode: string;
}
interface EarningRow {
  editorUserId: string;
  recordedAt: Date;
  /**
   * RECORDED | PAID | FAILED | FORFEITED. Defaulted by `completionsAgo` to
   * RECORDED so every pre-existing fixture keeps meaning what it meant.
   *
   * ⚠️ MODELLED, NOT DECORATIVE. Since 2026-08-15 a release FORFEITS the
   * editor's accrual, so a release writes an issue row AND an earning row. If
   * the double below ignored `status`, the forfeited earning would land in the
   * DENOMINATOR as well as the numerator and halve the very rate this file
   * exists to test.
   */
  status: string;
}
interface AlertRow {
  entityId: string;
  lastSeenAt: Date;
}

const store = {
  issues: [] as IssueRow[],
  earnings: [] as EarningRow[],
  openAlerts: [] as AlertRow[],
};

/**
 * A hand-rolled prisma double rather than the marketplace fake: this file is
 * about the RECONCILER's arithmetic and write discipline, and the three
 * delegates it touches are all read-only aggregates. Every filter the production
 * code passes is APPLIED here — an ignored `createdAt` bound would make the
 * whole rolling-window premise untestable.
 */
const prismaMock = {
  editRequestIssue: {
    async count({ where }: { where: Record<string, unknown> }) {
      return filterIssues(where).length;
    },
    async groupBy({
      by,
      where,
      having,
    }: {
      by: string[];
      where: Record<string, unknown>;
      having?: Record<string, { _count?: { gte?: number } }>;
    }) {
      const key = by[0] as keyof IssueRow;
      const counts = new Map<string, number>();
      for (const r of filterIssues(where)) {
        const k = String(r[key]);
        counts.set(k, (counts.get(k) ?? 0) + 1);
      }
      const gte = having?.[by[0]]?._count?.gte;
      return [...counts.entries()]
        .filter(([, n]) => (typeof gte === "number" ? n >= gte : true))
        .map(([k, n]) => ({ [by[0]]: k, _count: { _all: n } }));
    },
  },
  editorEarning: {
    async count({ where }: { where: Record<string, unknown> }) {
      const editorUserId = where.editorUserId as string;
      const gte = (where.recordedAt as { gte?: Date } | undefined)?.gte;
      // ⚠️ THE STATUS PREDICATE IS APPLIED FOR REAL. Ignoring it would make the
      // FORFEITED exclusion — the thing that stops a release counting in both
      // halves of the ratio — silently untested.
      const notStatus = (where.status as { not?: string } | undefined)?.not;
      return store.earnings.filter(
        (e) =>
          e.editorUserId === editorUserId &&
          (!gte || e.recordedAt.getTime() >= gte.getTime()) &&
          (!notStatus || e.status !== notStatus),
      ).length;
    },
  },
  systemAlert: {
    async findMany() {
      return store.openAlerts.map((r) => ({ ...r }));
    },
  },
  user: {
    async findUnique({ where }: { where: { id: string } }) {
      return { name: `Editor ${where.id}`, email: `${where.id}@example.com` };
    },
  },
};

function filterIssues(where: Record<string, unknown>): IssueRow[] {
  const kind = where.kind as string | undefined;
  const actor = where.actorUserId as string | { in: string[] } | undefined;
  const gte = (where.createdAt as { gte?: Date } | undefined)?.gte;
  return store.issues.filter((r) => {
    if (kind && r.kind !== kind) return false;
    if (typeof actor === "string" && r.actorUserId !== actor) return false;
    if (actor && typeof actor === "object" && !actor.in.includes(r.actorUserId)) return false;
    if (gte && r.createdAt.getTime() < gte.getTime()) return false;
    return true;
  });
}

vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return prismaMock;
  },
}));

// Typed with ONE parameter so `mock.calls[0][0]` is the recorded alert itself.
// A bare `vi.fn(async () => …)` types its calls as `[]`, and every assertion
// about WHAT was recorded would then be unwritable — which is most of this file.
const recordAlert = vi.fn(async (_input: Record<string, unknown>) => undefined);
const resolveAlert = vi.fn(async (_input: Record<string, unknown>) => 1);
vi.mock("../record", () => ({
  recordAlert: (input: Record<string, unknown>) => recordAlert(input),
  resolveAlert: (input: Record<string, unknown>) => resolveAlert(input),
}));

import {
  EDITOR_RELEASE_ALERT_MIN_RATE,
  EDITOR_RELEASE_ALERT_MIN_RELEASES,
  EDITOR_RELEASE_ALERT_REPEAT_MS,
  EDITOR_RELEASE_WINDOW_DAYS,
  getEditorReleaseStats,
  isEditorAboveReleaseThreshold,
  reconcileEditorReleaseAlerts,
} from "../editor-releases";

const NOW = new Date("2026-08-15T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const ED = "ed_1";

function releasesAgo(editorUserId: string, days: number[], reasonCode = "TOO_BUSY") {
  for (const d of days) {
    store.issues.push({
      actorUserId: editorUserId,
      kind: "EDITOR_RELEASE",
      createdAt: new Date(NOW.getTime() - d * DAY),
      reasonCode,
    });
  }
}

function completionsAgo(editorUserId: string, days: number[], status = "RECORDED") {
  for (const d of days) {
    store.earnings.push({
      editorUserId,
      recordedAt: new Date(NOW.getTime() - d * DAY),
      status,
    });
  }
}

beforeEach(() => {
  store.issues = [];
  store.earnings = [];
  store.openAlerts = [];
  vi.clearAllMocks();
});

describe("the threshold — one release is information, a pattern is a signal", () => {
  it("does NOT alert a brand-new editor who released their FIRST job", async () => {
    releasesAgo(ED, [1]);
    const res = await reconcileEditorReleaseAlerts(NOW);
    expect(recordAlert).not.toHaveBeenCalled();
    expect(res.recorded).toBe(0);
  });

  it("does NOT alert at TWO releases either — the floor is not 1 or 2", async () => {
    releasesAgo(ED, [1, 3]);
    await reconcileEditorReleaseAlerts(NOW);
    expect(recordAlert).not.toHaveBeenCalled();
    // …and the constant itself is what makes that true, so a silent lowering of
    // the floor to 2 fails here rather than in production.
    // ⚠️ RAISED 3 → 5 on 2026-08-15. Releases stopped being rare (a voluntary
    // release is now allowed on every claimed job, where it used to be refused
    // outright) and the 24h delivery window roughly tripled throughput, so 3 in
    // 30 days went from "a pattern" to "one bad week". The floor still has to
    // be >2 for the owner's stated reason, and is now higher for this one.
    expect(EDITOR_RELEASE_ALERT_MIN_RELEASES).toBeGreaterThan(2);
    expect(EDITOR_RELEASE_ALERT_MIN_RELEASES).toBe(5);
  });

  it("does NOT alert a HIGH-VOLUME editor whose absolute count is high but rate is low", async () => {
    releasesAgo(ED, [1, 3, 5]); // 3 — past the absolute floor
    completionsAgo(ED, Array.from({ length: 57 }, (_, i) => (i % 28) + 1)); // 57 finished
    const stats = await getEditorReleaseStats(ED, NOW);
    expect(stats.releases).toBe(3);
    expect(stats.rate).toBeLessThan(EDITOR_RELEASE_ALERT_MIN_RATE);

    await reconcileEditorReleaseAlerts(NOW);
    expect(recordAlert).not.toHaveBeenCalled();
  });

  it("DOES alert when both bounds are crossed", async () => {
    // 6 releases / 4 completions → 6 of 10, 60%. Both bounds cleared: past the
    // floor (raised to 5 on 2026-08-15 — see EDITOR_RELEASE_ALERT_MIN_RELEASES)
    // and past the 40% rate.
    releasesAgo(ED, [1, 2, 3, 4, 5, 6]);
    completionsAgo(ED, [2, 4, 6, 8]); // 6 of 10 → 60%
    const res = await reconcileEditorReleaseAlerts(NOW);

    expect(res.recorded).toBe(1);
    expect(recordAlert).toHaveBeenCalledTimes(1);
    const arg = recordAlert.mock.calls[0][0] as {
      severity: string;
      entityType: string;
      entityId: string;
      message: string;
      context: Record<string, unknown>;
    };
    expect(arg.severity).toBe("ERROR");
    // ENTITY-SCOPED per editor — this is what makes the fingerprint give one
    // open row per editor rather than one per release.
    expect(arg.entityType).toBe("user");
    expect(arg.entityId).toBe(ED);
    expect(arg.message).toContain("6 of 10");
    expect(arg.context.ratePct).toBe(60);
    expect(arg.context.windowDays).toBe(EDITOR_RELEASE_WINDOW_DAYS);
    // The reason breakdown is the point of the bounded set — "3 TOO_BUSY" and
    // "3 SOURCE_UNUSABLE" need different conversations.
    expect(arg.context.topReasons).toEqual({ TOO_BUSY: 6 });
  });
});

describe("⚠️ a FORFEITED accrual is not a completion — or the rate inverts", () => {
  /**
   * THE DEFECT THIS BLOCK EXISTS TO PREVENT, stated plainly.
   *
   * Since 2026-08-15 pay is minted at CLAIM and a release FORFEITS it, so ONE
   * release now writes TWO rows: an `EditRequestIssue` (the numerator) and a
   * FORFEITED `EditorEarning`. If the denominator counted that earning, every
   * release would add 1 to the top AND 1 to the bottom — an editor who released
   * 100% of their jobs would score 50%, and the alert would never fire for the
   * exact behaviour it was built to catch.
   */
  it("an editor who released EVERYTHING scores 100%, not 50%", async () => {
    releasesAgo(ED, [1, 2, 3, 4, 5, 6]);
    // The six forfeited accruals those releases left behind.
    completionsAgo(ED, [1, 2, 3, 4, 5, 6], "FORFEITED");

    const stats = await getEditorReleaseStats(ED, NOW);
    expect(stats.releases).toBe(6);
    expect(stats.completions).toBe(0);
    expect(stats.decided).toBe(6);
    expect(stats.rate).toBe(1);
    expect(isEditorAboveReleaseThreshold(stats)).toBe(true);
  });

  it("but a PAID accrual still counts — that job WAS finished", async () => {
    // Non-vacuity for the filter above: it is `{ not: "FORFEITED" }` and NOT
    // `{ equals: "RECORDED" }`. An equality filter would drop paid work out of
    // the denominator and inflate the rate of the longest-serving editors.
    releasesAgo(ED, [1, 2, 3, 4, 5, 6]);
    completionsAgo(ED, [1, 2, 3], "PAID");
    completionsAgo(ED, [4, 5, 6], "RECORDED");

    const stats = await getEditorReleaseStats(ED, NOW);
    expect(stats.completions).toBe(6);
    expect(stats.decided).toBe(12);
    expect(stats.rate).toBe(0.5);
  });
});

describe("the window is genuinely rolling", () => {
  it("ignores releases older than the window", async () => {
    releasesAgo(ED, [1, 3, EDITOR_RELEASE_WINDOW_DAYS + 5, EDITOR_RELEASE_WINDOW_DAYS + 9]);
    const stats = await getEditorReleaseStats(ED, NOW);
    expect(stats.releases).toBe(2); // NOT 4
    await reconcileEditorReleaseAlerts(NOW);
    expect(recordAlert).not.toHaveBeenCalled();
  });
});

describe("HAZARD 2 — per editor per window, never per release", () => {
  it("records ONCE for an editor with many releases in the window", async () => {
    releasesAgo(ED, [1, 2, 3, 4, 5, 6, 7, 8]);
    await reconcileEditorReleaseAlerts(NOW);
    // Eight releases, ONE alert.
    expect(recordAlert).toHaveBeenCalledTimes(1);
  });

  it("stays SILENT on a later tick while the incident is open and unchanged", async () => {
    releasesAgo(ED, [1, 2, 3, 4, 5]);
    store.openAlerts.push({ entityId: ED, lastSeenAt: new Date(NOW.getTime() - 60_000) });

    const res = await reconcileEditorReleaseAlerts(NOW);
    expect(recordAlert).not.toHaveBeenCalled();
    // ⚠️ AND IT DID NOT RESOLVE IT EITHER — the editor is still over threshold.
    expect(resolveAlert).not.toHaveBeenCalled();
    expect(res.recorded).toBe(0);
    expect(res.resolved).toBe(0);
  });

  it("re-records once the heartbeat has elapsed, so the incident never goes fully silent", async () => {
    releasesAgo(ED, [1, 2, 3, 4, 5]);
    store.openAlerts.push({
      entityId: ED,
      lastSeenAt: new Date(NOW.getTime() - EDITOR_RELEASE_ALERT_REPEAT_MS - 1000),
    });
    await reconcileEditorReleaseAlerts(NOW);
    expect(recordAlert).toHaveBeenCalledTimes(1);
  });

  it("a tick with nobody over threshold writes NOTHING at all", async () => {
    releasesAgo("ed_quiet", [2]);
    completionsAgo("ed_quiet", [1, 3, 5]);
    const res = await reconcileEditorReleaseAlerts(NOW);
    expect(recordAlert).not.toHaveBeenCalled();
    expect(resolveAlert).not.toHaveBeenCalled();
    expect(res).toEqual({ recorded: 0, resolved: 0, candidates: 0 });
  });
});

describe("HAZARD 1 — the resolve condition is DURABLE, not 'nothing happened this tick'", () => {
  it("does NOT resolve an editor who is still over threshold", async () => {
    // The open incident exists AND the condition still holds. A reconciler that
    // resolved "everything the candidate query didn't re-emit this tick" — which
    // is the exact bug — would close this row.
    releasesAgo(ED, [1, 2, 3, 4, 5]);
    completionsAgo(ED, [6]);
    store.openAlerts.push({ entityId: ED, lastSeenAt: new Date(NOW.getTime() - 60_000) });

    const stats = await getEditorReleaseStats(ED, NOW);
    expect(isEditorAboveReleaseThreshold(stats)).toBe(true);

    const res = await reconcileEditorReleaseAlerts(NOW);
    expect(resolveAlert).not.toHaveBeenCalled();
    expect(res.resolved).toBe(0);
  });

  it("DOES resolve once the rolling window has genuinely decayed below threshold", async () => {
    // Same three releases, but now they are all outside the window: the
    // condition has actually cleared, so the row must close.
    releasesAgo(ED, [
      EDITOR_RELEASE_WINDOW_DAYS + 1,
      EDITOR_RELEASE_WINDOW_DAYS + 2,
      EDITOR_RELEASE_WINDOW_DAYS + 3,
    ]);
    store.openAlerts.push({ entityId: ED, lastSeenAt: new Date(NOW.getTime() - 60_000) });

    const res = await reconcileEditorReleaseAlerts(NOW);
    expect(resolveAlert).toHaveBeenCalledTimes(1);
    const arg = resolveAlert.mock.calls[0][0] as {
      entityType: string;
      entityId: string;
    };
    // Entity-scoped, so it closes THIS editor's row and nobody else's.
    expect(arg.entityType).toBe("user");
    expect(arg.entityId).toBe(ED);
    expect(res.resolved).toBe(1);
  });

  it("DOES resolve when the rate falls because the editor started finishing jobs", async () => {
    releasesAgo(ED, [1, 2, 3]);
    completionsAgo(ED, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]); // 3 of 13 ≈ 23%
    store.openAlerts.push({ entityId: ED, lastSeenAt: new Date(NOW.getTime() - 60_000) });

    const res = await reconcileEditorReleaseAlerts(NOW);
    expect(resolveAlert).toHaveBeenCalledTimes(1);
    expect(res.resolved).toBe(1);
    // The releases are STILL there and still past the absolute floor — it is the
    // RATE bound that cleared, which is why both bounds are re-tested and not
    // just the count.
    expect((await getEditorReleaseStats(ED, NOW)).releases).toBe(3);
  });
});

describe("the stat itself", () => {
  it("reports 0% rather than dividing by zero when nothing has been decided", async () => {
    const stats = await getEditorReleaseStats("ed_new", NOW);
    expect(stats).toMatchObject({ releases: 0, completions: 0, decided: 0, rate: 0 });
    expect(isEditorAboveReleaseThreshold(stats)).toBe(false);
  });

  it("counts completions from EARNINGS, so a job in a revision round still counts", async () => {
    // The denominator deliberately does NOT come from `EditRequest.deliveredAt`,
    // which `requestEditRevision` NULLS — that would shrink the denominator for
    // exactly the editors doing extra rounds and inflate their rate.
    completionsAgo(ED, [1, 2]);
    releasesAgo(ED, [3]);
    const stats = await getEditorReleaseStats(ED, NOW);
    expect(stats.completions).toBe(2);
    expect(stats.decided).toBe(3);
    expect(stats.rate).toBeCloseTo(1 / 3, 5);
  });
});
