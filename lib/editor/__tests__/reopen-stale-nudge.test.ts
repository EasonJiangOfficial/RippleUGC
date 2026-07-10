/**
 * lib/editor/__tests__/reopen-stale-nudge.test.ts — the reopen→stale-nudge
 * interaction (Ultra Inc 6b, confirmed finding 2.2).
 *
 * When a VA bounces a SUBMITTED task back to its editor, reopenEditTaskForRevision
 * routes it to CLAIMED. The 6h stale-claim sweep (stale-nudge.ts) keys the "you
 * claimed this over 6 hours ago" nudge off `claimedAt < now-6h`. If re-open left
 * the ORIGINAL claim time, a task claimed >6h ago is falsely nudged within one
 * 5-min sweep tick of receiving FRESH revision work. The fix resets `claimedAt`
 * on the CLAIMED route; this test proves the reopened task is NOT nudged while a
 * genuinely-stale claim (never reopened) IS — so the sweep is real, not vacuous.
 *
 * Both functions run against ONE shared in-memory editTask store so the reset
 * written by reopen is exactly what the sweep reads.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

type Row = Record<string, unknown>;

const store = vi.hoisted(() => ({ editTasks: [] as Row[] }));

const h = vi.hoisted(() => ({
  createNotification: vi.fn(async (..._a: unknown[]) => undefined),
  recordAlert: vi.fn(async (..._a: unknown[]) => undefined),
}));

/**
 * where-matcher understanding the shapes stale-nudge.ts + pool.ts actually use:
 * scalar equality (incl. explicit null), `{ not: null }`, `{ lt: Date }`, and a
 * top-level `OR` array of sub-clauses.
 */
function whereMatch(row: Row, where: Row): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (k === "OR") {
      return (v as Row[]).some((sub) => whereMatch(row, sub));
    }
    if (v !== null && typeof v === "object" && !(v instanceof Date)) {
      const cond = v as Record<string, unknown>;
      if ("not" in cond) {
        return cond.not === null
          ? row[k] !== null && row[k] !== undefined
          : row[k] !== cond.not;
      }
      if ("lt" in cond) {
        const a = row[k];
        if (a === null || a === undefined) return false;
        return (
          new Date(a as string | Date).getTime() <
          new Date(cond.lt as string | Date).getTime()
        );
      }
      return false;
    }
    return row[k] === v;
  });
}

const prismaMock = vi.hoisted(() => ({
  editTask: {
    findUnique: vi.fn(async ({ where }: { where: Row }) => {
      return store.editTasks.find((t) => whereMatch(t, where)) ?? null;
    }),
    update: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const row = store.editTasks.find((t) => whereMatch(t, where));
      if (!row) throw new Error("Record to update not found.");
      Object.assign(row, data);
      return { ...row };
    }),
    findMany: vi.fn(
      async ({
        where,
        take,
      }: {
        where: Row;
        orderBy?: unknown;
        take?: number;
        select?: unknown;
      }) => {
        const hits = store.editTasks
          .filter((t) => whereMatch(t, where))
          .sort(
            (a, b) =>
              new Date(a.claimedAt as Date).getTime() -
              new Date(b.claimedAt as Date).getTime(),
          )
          .slice(0, take ?? undefined);
        // Emulate the `scheduledPost: { select: { description, script } }` include.
        return hits.map((t) => ({ ...t, scheduledPost: t.scheduledPost }));
      },
    ),
    updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const hits = store.editTasks.filter((t) => whereMatch(t, where));
      hits.forEach((t) => Object.assign(t, data));
      return { count: hits.length };
    }),
    count: vi.fn(async ({ where }: { where: Row }) => {
      return store.editTasks.filter((t) => whereMatch(t, where)).length;
    }),
  },
  // Recovery backstop: the sweep verifies the claimant still holds an editor seat
  // before nudging. Default: no seat found (overridden per-test).
  brandTeamMember: {
    findFirst: vi.fn(async (_args: { where: Row }) => null as Row | null),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/notification-service", () => ({
  createNotification: (...a: unknown[]) => h.createNotification(...a),
}));
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...a: unknown[]) => h.recordAlert(...a),
}));

import { reopenEditTaskForRevision } from "@/lib/editor/pool";
import { sweepStalePoolTasks } from "@/lib/editor/stale-nudge";

const H = 60 * 60 * 1000;

beforeEach(() => {
  store.editTasks.length = 0;
  vi.clearAllMocks();
});

describe("reopen → stale-nudge: a reopened claim is NOT falsely nudged", () => {
  it("resets the reopened task's clock so the 6h sweep skips it, but STILL nudges a genuinely-stale claim", async () => {
    // Task A: claimed 12h ago, VA bounced it (SUBMITTED) → about to be reopened.
    store.editTasks.push({
      id: "et-A",
      scheduledPostId: "sp-A",
      editorUserId: "editor-7",
      status: "SUBMITTED",
      claimedAt: new Date(Date.now() - 12 * H),
      submittedAt: new Date(Date.now() - 1 * H),
      lastNudgedAt: null,
      scheduledPost: { description: "Alpha edit", script: null },
    });
    // Task B (negative control): claimed 12h ago, never reopened — genuinely stale.
    store.editTasks.push({
      id: "et-B",
      scheduledPostId: "sp-B",
      editorUserId: "editor-9",
      status: "CLAIMED",
      claimedAt: new Date(Date.now() - 12 * H),
      submittedAt: null,
      lastNudgedAt: null,
      scheduledPost: { description: "Bravo edit", script: null },
    });

    // VA bounces Task A back to its editor — the clock must reset to now.
    await reopenEditTaskForRevision("sp-A", "Recut the intro", 2);
    const taskA = store.editTasks.find((t) => t.id === "et-A") as Row;
    expect(taskA.status).toBe("CLAIMED");
    // Fresh claim: within the last 6h → NOT stale.
    expect((taskA.claimedAt as Date).getTime()).toBeGreaterThan(Date.now() - H);

    const summary = await sweepStalePoolTasks(); // default now = new Date()

    // Exactly ONE nudge — the genuinely-stale Task B, never the reopened Task A.
    expect(summary.nudged).toBe(1);
    expect(h.createNotification).toHaveBeenCalledTimes(1);
    const notifiedUsers = h.createNotification.mock.calls.map(
      (c) => (c[0] as { userId: string }).userId,
    );
    expect(notifiedUsers).toEqual(["editor-9"]);
    expect(notifiedUsers).not.toContain("editor-7");

    // Task A untouched by the sweep (no cooldown stamp — it was never selected).
    expect(taskA.lastNudgedAt).toBeNull();
    // Task B got its cooldown stamp (it WAS nudged) — proves the sweep is live.
    const taskB = store.editTasks.find((t) => t.id === "et-B") as Row;
    expect(taskB.lastNudgedAt).toBeInstanceOf(Date);
  });
});

describe("stale-nudge recovery: a DEPARTED editor's stale claim is reopened, not nudged", () => {
  it("reopens a departed editor's task AVAILABLE (no nudge) while STILL nudging an active editor's stale claim", async () => {
    // Both tasks are 12h-stale and carry a brandId so the seat check runs.
    prismaMock.brandTeamMember.findFirst.mockImplementation(
      async ({ where }: { where: Row }) =>
        where.userId === "editor-live" ? ({ id: "m-live" } as Row) : null,
    );

    // Departed editor — no active seat → must be reopened, NOT nudged.
    store.editTasks.push({
      id: "et-dep",
      scheduledPostId: "sp-dep",
      editorUserId: "editor-gone",
      brandId: "brand-1",
      status: "CLAIMED",
      claimedAt: new Date(Date.now() - 12 * H),
      submittedAt: null,
      revisionNote: "Recut the intro",
      lastNudgedAt: null,
      scheduledPost: { description: "Departed edit", script: null },
    });
    // Active editor — still a seat → nudged as usual (the sweep stays live).
    store.editTasks.push({
      id: "et-live",
      scheduledPostId: "sp-live",
      editorUserId: "editor-live",
      brandId: "brand-1",
      status: "CLAIMED",
      claimedAt: new Date(Date.now() - 12 * H),
      submittedAt: null,
      revisionNote: null,
      lastNudgedAt: null,
      scheduledPost: { description: "Active edit", script: null },
    });

    const summary = await sweepStalePoolTasks();

    // Only the ACTIVE editor was nudged; the departed one never.
    expect(summary.nudged).toBe(1);
    expect(h.createNotification).toHaveBeenCalledTimes(1);
    const notified = h.createNotification.mock.calls.map(
      (c) => (c[0] as { userId: string }).userId,
    );
    expect(notified).toEqual(["editor-live"]);
    expect(notified).not.toContain("editor-gone");

    // The departed editor's task was thrown back to the pool (note preserved).
    const dep = store.editTasks.find((t) => t.id === "et-dep") as Row;
    expect(dep.status).toBe("AVAILABLE");
    expect(dep.editorUserId).toBeNull();
    expect(dep.claimedAt).toBeNull();
    expect(dep.revisionNote).toBe("Recut the intro"); // the WHY survives
    expect(dep.lastNudgedAt).toBeNull(); // never stamped (never nudged)

    // The active editor's task stays CLAIMED and gets its cooldown stamp.
    const live = store.editTasks.find((t) => t.id === "et-live") as Row;
    expect(live.status).toBe("CLAIMED");
    expect(live.editorUserId).toBe("editor-live");
    expect(live.lastNudgedAt).toBeInstanceOf(Date);
  });
});

describe("stale-nudge orphan recovery: a CLAIMED task with a NULL editor is reopened", () => {
  it("reopens an editor-less CLAIMED task (FK SetNull on user deletion) → AVAILABLE, note preserved, never nudged", async () => {
    // A committed CLAIMED task ALWAYS has a non-null editor; the only way it goes
    // null is the EditTask.editor FK's onDelete: SetNull when the claiming user is
    // deleted — leaving the task CLAIMED-but-editor-less: invisible to the pool
    // read AND un-nudgeable (nudge skips null editors). The sweep must throw it
    // back to the pool. Note the OLD claimedAt survives the SetNull (only the FK
    // nulls), so this row would otherwise sit stranded forever.
    store.editTasks.push({
      id: "et-orphan",
      scheduledPostId: "sp-orphan",
      editorUserId: null,
      brandId: "brand-1",
      status: "CLAIMED",
      claimedAt: new Date(Date.now() - 12 * H),
      submittedAt: null,
      revisionNote: "Fix the captions",
      lastNudgedAt: null,
      scheduledPost: { description: "Orphan edit", script: null },
    });
    // A negative control: an ACTIVE editor's stale claim still nudges, proving the
    // orphan reopen didn't cannibalise the nudge pass.
    prismaMock.brandTeamMember.findFirst.mockImplementation(
      async ({ where }: { where: Row }) =>
        where.userId === "editor-live" ? ({ id: "m-live" } as Row) : null,
    );
    store.editTasks.push({
      id: "et-live",
      scheduledPostId: "sp-live",
      editorUserId: "editor-live",
      brandId: "brand-1",
      status: "CLAIMED",
      claimedAt: new Date(Date.now() - 12 * H),
      submittedAt: null,
      revisionNote: null,
      lastNudgedAt: null,
      scheduledPost: { description: "Active edit", script: null },
    });

    const summary = await sweepStalePoolTasks();

    // The orphan was reopened; only the active editor was nudged.
    expect(summary.orphanReopened).toBe(1);
    expect(summary.nudged).toBe(1);
    const notified = h.createNotification.mock.calls.map(
      (c) => (c[0] as { userId: string }).userId,
    );
    expect(notified).toEqual(["editor-live"]);

    const orphan = store.editTasks.find((t) => t.id === "et-orphan") as Row;
    expect(orphan.status).toBe("AVAILABLE");
    expect(orphan.editorUserId).toBeNull();
    expect(orphan.claimedAt).toBeNull();
    expect(orphan.lastNudgedAt).toBeNull();
    expect(orphan.revisionNote).toBe("Fix the captions"); // the WHY survives
  });
});
