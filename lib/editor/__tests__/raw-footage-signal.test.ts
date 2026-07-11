/**
 * lib/editor/__tests__/raw-footage-signal.test.ts — the ULTRA RAW-upload →
 * editor-pool signal (owner directive: raw footage in Drive must auto-populate
 * the Ripple editor pool WITHOUT the creator touching the app).
 *
 * Negative-heavy: proves the cursor never re-processes, the footageReadyAt stamp
 * is once-only (a second file never overwrites it), the notification fires
 * exactly once per (task, editor) and NOT again on a re-poll, terminal
 * (DONE/SUBMITTED/VOID) tasks are never stamped, the assigned-editor →
 * platform-org fallback works, and an orphan RAW arrival raises the named alert
 * without minting anything.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

type Row = Record<string, unknown>;

const store = vi.hoisted(() => ({
  editTasks: [] as Row[],
  editorAssignments: [] as Row[],
  platformOrg: null as Row | null,
  seats: [] as Row[],
}));

const h = vi.hoisted(() => ({
  seenDedupeKeys: new Set<string>(),
  createNotification: vi.fn(async (input: Row) => {
    const key = input.dedupeKey as string | undefined;
    if (key && h.seenDedupeKeys.has(key)) return { ok: true, deduped: true };
    if (key) h.seenDedupeKeys.add(key);
    return { ok: true, notificationId: "n-1" };
  }),
  recordAlert: vi.fn(async (_input: Row) => undefined),
  mintOpenUltraRowsForCreator: vi.fn(async (_creatorUserId: string) => ({
    minted: 0,
  })),
}));

/** where-matcher covering scalar eq (incl null), `{ in: [...] }`, `{ not: null }`. */
function whereMatch(row: Row, where: Row): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (v !== null && typeof v === "object" && !(v instanceof Date)) {
      const cond = v as Record<string, unknown>;
      if ("in" in cond) return (cond.in as unknown[]).includes(row[k]);
      if ("not" in cond) {
        return cond.not === null
          ? row[k] !== null && row[k] !== undefined
          : row[k] !== cond.not;
      }
      return false;
    }
    return row[k] === v;
  });
}

const prismaMock = vi.hoisted(() => ({
  editTask: {
    findMany: vi.fn(async ({ where }: { where: Row }) =>
      store.editTasks.filter((t) => whereMatch(t, where)).map((t) => ({ ...t })),
    ),
    updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const hits = store.editTasks.filter((t) => whereMatch(t, where));
      hits.forEach((t) => Object.assign(t, data));
      return { count: hits.length };
    }),
    count: vi.fn(async ({ where }: { where: Row }) =>
      store.editTasks.filter((t) => whereMatch(t, where)).length,
    ),
  },
  editorAssignment: {
    findMany: vi.fn(async ({ where }: { where: Row }) =>
      store.editorAssignments
        .filter((a) => a.creatorUserId === where.creatorUserId)
        .map((a) => ({ editorUserId: a.editorUserId })),
    ),
  },
  user: {
    findFirst: vi.fn(async ({ where }: { where: Row }) =>
      where.isPlatformOrg === true && store.platformOrg
        ? { id: store.platformOrg.id }
        : null,
    ),
  },
  brandTeamMember: {
    findMany: vi.fn(async ({ where }: { where: Row }) =>
      store.seats
        .filter((s) => s.brandId === where.brandId)
        .map((s) => ({ userId: s.userId })),
    ),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/notification-service", () => ({
  createNotification: (...a: unknown[]) => h.createNotification(a[0] as Row),
}));
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...a: unknown[]) => h.recordAlert(a[0] as Row),
}));
vi.mock("@/lib/editor/pool-mint", () => ({
  mintOpenUltraRowsForCreator: (...a: unknown[]) =>
    h.mintOpenUltraRowsForCreator(a[0] as string),
}));

import {
  signalRawFootageArrived,
  restampFootageReadyForCreator,
  filterNewRawFiles,
  nextRawCursor,
} from "@/lib/editor/raw-footage-signal";

beforeEach(() => {
  store.editTasks.length = 0;
  store.editorAssignments.length = 0;
  store.platformOrg = null;
  store.seats.length = 0;
  h.seenDedupeKeys.clear();
  vi.clearAllMocks();
  h.mintOpenUltraRowsForCreator.mockResolvedValue({ minted: 0 });
});

function availableTask(id: string, spId: string): Row {
  return {
    id,
    scheduledPostId: spId,
    creatorUserId: "creator-1",
    status: "AVAILABLE",
    footageReadyAt: null,
  };
}

// ─── Cursor helpers (pure) ──────────────────────────────────────────────────

describe("filterNewRawFiles — the never-re-process cursor", () => {
  const files = [
    { id: "a", createdTime: "2026-07-01T00:00:00.000Z" },
    { id: "b", createdTime: "2026-07-05T00:00:00.000Z" },
  ];

  it("null cursor (first poll) → EVERY file is new", () => {
    expect(filterNewRawFiles(files, null).map((f) => f.id)).toEqual(["a", "b"]);
  });

  it("cursor at the high-water mark → NOTHING new (second poll is a no-op)", () => {
    const cursor = new Date("2026-07-05T00:00:00.000Z");
    expect(filterNewRawFiles(files, cursor)).toEqual([]);
  });

  it("cursor between files → only the strictly-newer file", () => {
    const cursor = new Date("2026-07-03T00:00:00.000Z");
    expect(filterNewRawFiles(files, cursor).map((f) => f.id)).toEqual(["b"]);
  });

  it("missing/unparseable createdTime → treated as new (fail-open, idempotent downstream)", () => {
    const cursor = new Date("2026-07-05T00:00:00.000Z");
    expect(
      filterNewRawFiles([{ id: "x", createdTime: null }], cursor).map((f) => f.id),
    ).toEqual(["x"]);
  });
});

describe("nextRawCursor — high-water advance", () => {
  it("advances to the latest createdTime across the WHOLE listing", () => {
    const files = [
      { id: "a", createdTime: "2026-07-01T00:00:00.000Z" },
      { id: "b", createdTime: "2026-07-09T00:00:00.000Z" },
    ];
    expect(nextRawCursor(files, null).toISOString()).toBe(
      "2026-07-09T00:00:00.000Z",
    );
  });

  it("never moves backwards below the current cursor", () => {
    const files = [{ id: "a", createdTime: "2026-07-01T00:00:00.000Z" }];
    const cursor = new Date("2026-07-05T00:00:00.000Z");
    expect(nextRawCursor(files, cursor).toISOString()).toBe(
      "2026-07-05T00:00:00.000Z",
    );
  });

  it("no parseable time + null cursor → advances to now (no infinite reprocess)", () => {
    const now = new Date("2026-07-11T12:00:00.000Z");
    expect(nextRawCursor([{ id: "a", createdTime: null }], null, now)).toEqual(
      now,
    );
  });
});

// ─── signalRawFootageArrived ────────────────────────────────────────────────

describe("signalRawFootageArrived — stamp once, notify once, orphan alert", () => {
  const NOW = new Date("2026-07-11T10:00:00.000Z");

  it("stamps every live task ONCE and notifies the ASSIGNED editor per task", async () => {
    store.editTasks.push(availableTask("et-1", "sp-1"), availableTask("et-2", "sp-2"));
    store.editorAssignments.push({ creatorUserId: "creator-1", editorUserId: "editor-1" });

    const summary = await signalRawFootageArrived({
      creatorUserId: "creator-1",
      newFileCount: 3,
      now: NOW,
    });

    expect(summary.stamped).toBe(2);
    expect(summary.orphan).toBe(false);
    for (const t of store.editTasks) expect(t.footageReadyAt).toEqual(NOW);

    // One notification per (task, editor) = 2 tasks × 1 editor.
    expect(h.createNotification).toHaveBeenCalledTimes(2);
    const keys = h.createNotification.mock.calls.map(
      (c) => (c[0] as Row).dedupeKey,
    );
    expect(new Set(keys)).toEqual(
      new Set([
        "editor-footage-ready:sp-1:editor-1",
        "editor-footage-ready:sp-2:editor-1",
      ]),
    );
    expect(h.recordAlert).not.toHaveBeenCalled();
  });

  it("a SECOND poll (no new footage) re-stamps NOTHING and re-notifies NOBODY", async () => {
    store.editTasks.push(availableTask("et-1", "sp-1"));
    store.editorAssignments.push({ creatorUserId: "creator-1", editorUserId: "editor-1" });

    await signalRawFootageArrived({ creatorUserId: "creator-1", newFileCount: 1, now: NOW });
    const firstStamp = store.editTasks[0].footageReadyAt;
    expect(firstStamp).toEqual(NOW);
    vi.clearAllMocks();

    // Second call — a later "file" would try to stamp, but the null-guard blocks it.
    const LATER = new Date("2026-07-11T20:00:00.000Z");
    const summary = await signalRawFootageArrived({
      creatorUserId: "creator-1",
      newFileCount: 1,
      now: LATER,
    });

    expect(summary.stamped).toBe(0);
    expect(prismaMock.editTask.updateMany).not.toHaveBeenCalled(); // no re-write
    expect(store.editTasks[0].footageReadyAt).toEqual(firstStamp); // NOT overwritten
    expect(h.createNotification).not.toHaveBeenCalled(); // no re-notify
  });

  it("falls back to ALL platform-org editor seats when the creator has NO assigned editor", async () => {
    store.editTasks.push(availableTask("et-1", "sp-1"));
    store.platformOrg = { id: "org-ripple" };
    store.seats.push(
      { brandId: "org-ripple", userId: "editor-A" },
      { brandId: "org-ripple", userId: "editor-B" },
      { brandId: "some-other-org", userId: "editor-elsewhere" },
    );

    await signalRawFootageArrived({ creatorUserId: "creator-1", newFileCount: 1, now: NOW });

    const notified = h.createNotification.mock.calls.map(
      (c) => (c[0] as Row).userId,
    );
    expect(new Set(notified)).toEqual(new Set(["editor-A", "editor-B"]));
    expect(notified).not.toContain("editor-elsewhere"); // wrong org never pinged
  });

  it("never stamps DONE / SUBMITTED / VOID tasks — only AVAILABLE / CLAIMED", async () => {
    store.editTasks.push(
      availableTask("et-live", "sp-live"),
      { id: "et-done", scheduledPostId: "sp-done", creatorUserId: "creator-1", status: "DONE", footageReadyAt: null },
      { id: "et-void", scheduledPostId: "sp-void", creatorUserId: "creator-1", status: "VOID", footageReadyAt: null },
      { id: "et-sub", scheduledPostId: "sp-sub", creatorUserId: "creator-1", status: "SUBMITTED", footageReadyAt: null },
    );
    store.editorAssignments.push({ creatorUserId: "creator-1", editorUserId: "editor-1" });

    const summary = await signalRawFootageArrived({
      creatorUserId: "creator-1",
      newFileCount: 1,
      now: NOW,
    });

    expect(summary.stamped).toBe(1);
    expect(store.editTasks.find((t) => t.id === "et-live")!.footageReadyAt).toEqual(NOW);
    for (const id of ["et-done", "et-void", "et-sub"]) {
      expect(store.editTasks.find((t) => t.id === id)!.footageReadyAt).toBeNull();
    }
    // One live task exists → not an orphan.
    expect(summary.orphan).toBe(false);
    expect(h.recordAlert).not.toHaveBeenCalled();
  });

  it("ORPHAN: new footage but zero open rows AND zero live tasks → named alert once, nothing minted/notified", async () => {
    // A creator with only a DONE task (prior work) uploads fresh footage with no
    // new script row: nothing live to attach it to.
    store.editTasks.push({
      id: "et-done",
      scheduledPostId: "sp-done",
      creatorUserId: "creator-1",
      status: "DONE",
      footageReadyAt: null,
    });

    const summary = await signalRawFootageArrived({
      creatorUserId: "creator-1",
      newFileCount: 2,
      driveWatchFolderId: "dwf-1",
      campaignId: "camp-1",
      now: NOW,
    });

    expect(summary).toMatchObject({ minted: 0, stamped: 0, notified: 0, orphan: true });
    expect(h.createNotification).not.toHaveBeenCalled();
    expect(h.recordAlert).toHaveBeenCalledTimes(1);
    const alert = h.recordAlert.mock.calls[0][0] as Row;
    expect(alert.code).toBe("ULTRA_RAW_WITHOUT_OPEN_ROW");
    expect(alert.severity).toBe("WARN"); // non-ERROR by design
    expect(alert.entityId).toBe("creator-1");
    expect((alert.context as Row).newFileCount).toBe(2);
  });

  it("passes the mint count through and mints for THIS creator only", async () => {
    h.mintOpenUltraRowsForCreator.mockResolvedValue({ minted: 4 });
    store.editTasks.push(availableTask("et-1", "sp-1"));

    const summary = await signalRawFootageArrived({
      creatorUserId: "creator-1",
      newFileCount: 1,
      now: NOW,
    });

    expect(summary.minted).toBe(4);
    expect(h.mintOpenUltraRowsForCreator).toHaveBeenCalledWith("creator-1");
  });
});

// ─── restampFootageReadyForCreator — the late-mint re-stamp sweep (F1 fix) ──
//
// A script row DROPPED AFTER footage already arrived: the cursor has already
// passed every RAW file (filterNewRawFiles returns [] forever), so the
// newFiles-gated signalRawFootageArrived path above never fires again for it.
// The worker now calls this sweep on every tick whose RAW listing is
// non-empty, independent of the cursor, so a task minted afterwards (by the
// periodic 5-min sweep, footageReadyAt=null) still gets stamped + notified.

describe("restampFootageReadyForCreator — the late-mint re-stamp sweep", () => {
  const NOW = new Date("2026-07-11T10:00:00.000Z");

  it("AC1: late-dropped row — stamps the unstamped open task and notifies its editor once, even with no new footage this tick", async () => {
    store.editTasks.push(availableTask("et-late", "sp-late"));
    store.editorAssignments.push({ creatorUserId: "creator-1", editorUserId: "editor-1" });

    const summary = await restampFootageReadyForCreator({
      creatorUserId: "creator-1",
      now: NOW,
    });

    expect(summary).toEqual({ stamped: 1, notified: 1 });
    expect(store.editTasks[0].footageReadyAt).toEqual(NOW);
    expect(h.createNotification).toHaveBeenCalledTimes(1);
    expect((h.createNotification.mock.calls[0][0] as Row).dedupeKey).toBe(
      "editor-footage-ready:sp-late:editor-1",
    );

    // Narrower than signalRawFootageArrived by design: no mint, no orphan alert.
    expect(h.mintOpenUltraRowsForCreator).not.toHaveBeenCalled();
    expect(h.recordAlert).not.toHaveBeenCalled();
  });

  it("AC2: the SAME tick repeated re-stamps NOTHING and re-notifies NOBODY (dedupe + null-guard)", async () => {
    store.editTasks.push(availableTask("et-late", "sp-late"));
    store.editorAssignments.push({ creatorUserId: "creator-1", editorUserId: "editor-1" });

    await restampFootageReadyForCreator({ creatorUserId: "creator-1", now: NOW });
    const firstStamp = store.editTasks[0].footageReadyAt;
    vi.clearAllMocks();

    const LATER = new Date("2026-07-11T20:00:00.000Z");
    const summary = await restampFootageReadyForCreator({
      creatorUserId: "creator-1",
      now: LATER,
    });

    expect(summary).toEqual({ stamped: 0, notified: 0 });
    expect(prismaMock.editTask.updateMany).not.toHaveBeenCalled();
    expect(store.editTasks[0].footageReadyAt).toEqual(firstStamp); // NOT overwritten
    expect(h.createNotification).not.toHaveBeenCalled();
  });

  it("a creator with NO unstamped live tasks is a total no-op (nothing to stamp, nobody to notify)", async () => {
    store.editTasks.push({ ...availableTask("et-1", "sp-1"), footageReadyAt: NOW });

    const summary = await restampFootageReadyForCreator({
      creatorUserId: "creator-1",
      now: new Date("2026-07-11T11:00:00.000Z"),
    });

    expect(summary).toEqual({ stamped: 0, notified: 0 });
    expect(h.createNotification).not.toHaveBeenCalled();
  });

  it("never stamps DONE / SUBMITTED / VOID tasks — only AVAILABLE / CLAIMED", async () => {
    store.editTasks.push(
      { id: "et-done", scheduledPostId: "sp-done", creatorUserId: "creator-1", status: "DONE", footageReadyAt: null },
      { id: "et-void", scheduledPostId: "sp-void", creatorUserId: "creator-1", status: "VOID", footageReadyAt: null },
    );

    const summary = await restampFootageReadyForCreator({
      creatorUserId: "creator-1",
      now: NOW,
    });

    expect(summary).toEqual({ stamped: 0, notified: 0 });
    for (const t of store.editTasks) expect(t.footageReadyAt).toBeNull();
  });

  it("scopes to the given creatorUserId only — a different creator's unstamped task is untouched", async () => {
    store.editTasks.push(
      availableTask("et-mine", "sp-mine"),
      { ...availableTask("et-other", "sp-other"), creatorUserId: "creator-2" },
    );
    store.editorAssignments.push({ creatorUserId: "creator-1", editorUserId: "editor-1" });

    await restampFootageReadyForCreator({ creatorUserId: "creator-1", now: NOW });

    expect(store.editTasks.find((t) => t.id === "et-mine")!.footageReadyAt).toEqual(NOW);
    expect(store.editTasks.find((t) => t.id === "et-other")!.footageReadyAt).toBeNull();
  });
});
