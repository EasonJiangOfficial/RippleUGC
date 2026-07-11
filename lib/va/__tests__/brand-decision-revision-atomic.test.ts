/**
 * lib/va/__tests__/brand-decision-revision-atomic.test.ts — S10.
 *
 * requestBrandRevision must apply the post transition (PENDING_APPROVAL → the
 * footage REQUEST_REVISION patch) AND re-open the durable pool task carrying the
 * VA note ATOMICALLY. Before S10 the post write committed first and the re-open
 * was best-effort (`.catch(()=>{})`): a re-open failure left the post EDITING
 * while the task stayed SUBMITTED — invisible to EVERY queue (the pool hides
 * non-AVAILABLE/CLAIMED rows; the stale-nudge keys on CLAIMED), so the revision
 * silently vanished.
 *
 * These tests run the REAL pure `planFootageTransition` over a faithful in-memory
 * store whose `$transaction` SNAPSHOTS + ROLLS BACK on any throw, exactly like
 * Prisma's all-or-nothing semantics — so a rolled-back revision is observable.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

type Row = Record<string, unknown>;

const store = vi.hoisted(() => ({
  posts: [] as Row[],
  editTasks: [] as Row[],
  members: [] as Row[],
  // Durable "iterations per brand" ledger (owner directive 2026-07-10).
  events: [] as Row[],
  // Injected failure: when set, editTask.update throws (models a re-open failure).
  failEditTaskUpdate: false,
  // Injected failure: when set, postRevisionEvent.create throws (models an
  // event-write failure) — proves the WHOLE revision rolls back with it.
  failEventCreate: false,
}));

function whereMatch(row: Row, where: Row): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (v !== null && typeof v === "object" && !(v instanceof Date)) {
      const cond = v as Record<string, unknown>;
      if ("in" in cond) return (cond.in as unknown[]).includes(row[k]);
    }
    return row[k] === v;
  });
}

const mockPrisma = vi.hoisted(() => ({
  scheduledPost: {
    updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const hits = store.posts.filter((p) => whereMatch(p, where));
      hits.forEach((p) => Object.assign(p, data));
      return { count: hits.length };
    }),
  },
  editTask: {
    findUnique: vi.fn(
      async ({ where }: { where: Row }) =>
        store.editTasks.find((t) => whereMatch(t, where)) ?? null,
    ),
    update: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
      if (store.failEditTaskUpdate) throw new Error("pool re-open failed (DB down)");
      const row = store.editTasks.find((t) => whereMatch(t, where));
      if (!row) throw new Error("Record to update not found.");
      Object.assign(row, data);
      return { ...row };
    }),
  },
  brandTeamMember: {
    findFirst: vi.fn(
      async ({ where }: { where: Row }) =>
        store.members.find((m) => whereMatch(m, where)) ?? null,
    ),
  },
  // Durable "iterations per brand" ledger (owner directive 2026-07-10).
  postRevisionEvent: {
    create: vi.fn(async ({ data }: { data: Row }) => {
      if (store.failEventCreate) throw new Error("event write failed (DB down)");
      const row = { id: `ev-${store.events.length + 1}`, createdAt: new Date(), ...data };
      store.events.push(row);
      return row;
    }),
  },
  // Interactive transaction with SNAPSHOT + ROLLBACK on throw — the whole point
  // of S10: a re-open failure must undo the committed post transition. Also
  // covers the event write: a failure there must roll back the post + task too.
  $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
    const snapPosts = store.posts.map((r) => ({ ...r }));
    const snapTasks = store.editTasks.map((r) => ({ ...r }));
    const snapEvents = store.events.map((r) => ({ ...r }));
    try {
      return await fn(mockPrisma);
    } catch (err) {
      store.posts.length = 0;
      store.posts.push(...snapPosts);
      store.editTasks.length = 0;
      store.editTasks.push(...snapTasks);
      store.events.length = 0;
      store.events.push(...snapEvents);
      throw err;
    }
  }),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// Best-effort side effects — mocked so a failure in them can't mask the decision.
const h = vi.hoisted(() => ({
  notify: vi.fn(async (..._a: unknown[]) => undefined),
  cancelWarmup: vi.fn(async (..._a: unknown[]) => undefined),
  cancelReminder: vi.fn(async (..._a: unknown[]) => undefined),
}));
vi.mock("@/lib/notification-service", () => ({
  notifyEditorsRevisionRequested: (...a: unknown[]) => h.notify(...a),
}));
vi.mock("@/lib/va/warmup-reminder", () => ({
  cancelVaWarmupReminderJobs: (...a: unknown[]) => h.cancelWarmup(...a),
}));
vi.mock("@/lib/queue", () => ({
  cancelPostReminderJob: (...a: unknown[]) => h.cancelReminder(...a),
}));

import { requestBrandRevision, type ScopedApprovalPost } from "@/lib/va/brand-decision";

const CREATOR = "creator-1";
const CREATORS = [CREATOR];
const VA_USER_ID = "va-1";

/** A brand-ready held post (FEEDBACK / DONE) the VA is about to bounce back. */
function scopedPost(over: Partial<ScopedApprovalPost> = {}): ScopedApprovalPost {
  return {
    id: "sp-1",
    userId: CREATOR,
    status: "PENDING_APPROVAL",
    creativePhase: "FEEDBACK",
    editorState: "DONE",
    editRevisionCount: 1,
    footageApprovedAt: new Date("2026-07-01T00:00:00.000Z"),
    description: "Nike cut",
    script: "hook/body/cta",
    scheduledAt: new Date("2026-07-10T15:00:00.000Z"),
    ultraScriptDroppedAt: null,
    // Denormalized Campaign.brandId (owner directive 2026-07-10 — revision
    // iterations per brand). Defaults to a brand-sponsored post.
    campaignBrandId: "brand-1",
    ...over,
  };
}

/** Seed the DB row that backs the scoped post (what the guarded write mutates). */
function seedPostRow(over: Row = {}): Row {
  const row: Row = {
    id: "sp-1",
    userId: CREATOR,
    status: "PENDING_APPROVAL",
    creativePhase: "FEEDBACK",
    editorState: "DONE",
    editRevisionCount: 1,
    footageApprovedAt: new Date("2026-07-01T00:00:00.000Z"),
    vaSentToBrandAt: new Date("2026-07-02T00:00:00.000Z"),
    vaDecidedAt: null,
    ...over,
  };
  store.posts.push(row);
  return row;
}

beforeEach(() => {
  store.posts.length = 0;
  store.editTasks.length = 0;
  store.members.length = 0;
  store.events.length = 0;
  store.failEditTaskUpdate = false;
  store.failEventCreate = false;
  vi.clearAllMocks();
});

describe("requestBrandRevision — S10 atomic post-transition + pool re-open", () => {
  it("SUCCESS commits BOTH: post → EDITING (revision bumped) AND the task re-opens", async () => {
    seedPostRow();
    store.editTasks.push({
      id: "et-1",
      scheduledPostId: "sp-1",
      editorUserId: null, // unclaimed → re-opens AVAILABLE
      brandId: "brand-1",
      status: "SUBMITTED",
      revisionNote: null,
      editRevisionCount: 1,
      submittedAt: new Date(),
      lastNudgedAt: new Date(),
      claimedAt: null,
    });

    const res = await requestBrandRevision(scopedPost(), CREATORS, VA_USER_ID, "Recut the hook");

    expect(res).toEqual({ ok: true });
    // Post transition committed.
    const post = store.posts[0];
    expect(post.creativePhase).toBe("EDITING");
    expect(post.editorState).toBe("NOT_STARTED");
    expect(post.editRevisionCount).toBe(2);
    expect(post.footageApprovedAt).toBeNull();
    expect(post.vaSentToBrandAt).toBeNull(); // stale "sent" chip cleared
    expect(post.vaDecidedAt).toBeInstanceOf(Date);
    // Pool re-open committed IN THE SAME transaction.
    const task = store.editTasks[0];
    expect(task.status).toBe("AVAILABLE");
    expect(task.revisionNote).toBe("Recut the hook"); // the WHY persisted
    expect(task.editRevisionCount).toBe(2);
    expect(task.submittedAt).toBeNull();
    // Exactly ONE transaction wrapped both writes.
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    // Best-effort notify fired OUTSIDE the tx.
    expect(h.notify).toHaveBeenCalledTimes(1);
    // Durable ledger event committed IN THE SAME transaction (owner directive
    // 2026-07-10).
    expect(store.events).toHaveLength(1);
    expect(store.events[0]).toMatchObject({
      scheduledPostId: "sp-1",
      source: "VA_BRAND",
      note: "Recut the hook",
      requestedByUserId: VA_USER_ID,
      brandId: "brand-1",
    });
  });

  it("RE-OPEN FAILURE rolls the WHOLE revision back: post STILL PENDING_APPROVAL, task STILL SUBMITTED, retryable 409", async () => {
    seedPostRow();
    store.editTasks.push({
      id: "et-1",
      scheduledPostId: "sp-1",
      editorUserId: null,
      brandId: "brand-1",
      status: "SUBMITTED",
      revisionNote: null,
      editRevisionCount: 1,
      submittedAt: new Date("2026-07-03T00:00:00.000Z"),
      lastNudgedAt: null,
      claimedAt: null,
    });
    store.failEditTaskUpdate = true; // the re-open throws inside the tx

    const res = await requestBrandRevision(scopedPost(), CREATORS, VA_USER_ID, "Recut the hook");

    // Retryable conflict shape — never a silent half-commit.
    expect(res).toEqual({
      ok: false,
      status: 409,
      message: "Post is no longer pending approval",
    });
    // ROLLED BACK: the post never moved out of PENDING_APPROVAL / FEEDBACK/DONE.
    const post = store.posts[0];
    expect(post.status).toBe("PENDING_APPROVAL");
    expect(post.creativePhase).toBe("FEEDBACK");
    expect(post.editorState).toBe("DONE");
    expect(post.editRevisionCount).toBe(1); // NOT bumped
    expect(post.footageApprovedAt).toEqual(new Date("2026-07-01T00:00:00.000Z"));
    expect(post.vaSentToBrandAt).toEqual(new Date("2026-07-02T00:00:00.000Z"));
    // And the task is untouched — still SUBMITTED (invisible-strand averted).
    const task = store.editTasks[0];
    expect(task.status).toBe("SUBMITTED");
    expect(task.revisionNote).toBeNull();
    expect(task.editRevisionCount).toBe(1);
    // A rolled-back decision must NOT fire the editor notify.
    expect(h.notify).not.toHaveBeenCalled();
    // ROLLED BACK: no event survives a rolled-back revision.
    expect(store.events).toHaveLength(0);
  });

  it("NO-TASK revision (non-pool / non-Ultra row) commits the post transition and is unaffected", async () => {
    seedPostRow();
    // No editTask for sp-1 at all → re-open is a true no-op, the post still moves.

    const res = await requestBrandRevision(scopedPost(), CREATORS, VA_USER_ID, "Add captions");

    expect(res).toEqual({ ok: true });
    const post = store.posts[0];
    expect(post.creativePhase).toBe("EDITING");
    expect(post.editRevisionCount).toBe(2);
    // Never conjured a phantom pool task for a non-Ultra post.
    expect(store.editTasks).toHaveLength(0);
    expect(mockPrisma.editTask.update).not.toHaveBeenCalled();
    // The event ledger is independent of the Ultra pool task — a non-Ultra
    // revision STILL gets its durable event.
    expect(store.events).toHaveLength(1);
    expect(store.events[0]).toMatchObject({ scheduledPostId: "sp-1", source: "VA_BRAND" });
  });

  it("EVENT-WRITE FAILURE rolls the WHOLE revision back too: post STILL PENDING_APPROVAL, task STILL SUBMITTED, no event, retryable 409", async () => {
    seedPostRow();
    store.editTasks.push({
      id: "et-1",
      scheduledPostId: "sp-1",
      editorUserId: null,
      brandId: "brand-1",
      status: "SUBMITTED",
      revisionNote: null,
      editRevisionCount: 1,
      submittedAt: new Date("2026-07-03T00:00:00.000Z"),
      lastNudgedAt: null,
      claimedAt: null,
    });
    store.failEventCreate = true; // the ledger write throws inside the tx

    const res = await requestBrandRevision(scopedPost(), CREATORS, VA_USER_ID, "Recut the hook");

    expect(res).toEqual({
      ok: false,
      status: 409,
      message: "Post is no longer pending approval",
    });
    const post = store.posts[0];
    expect(post.status).toBe("PENDING_APPROVAL");
    expect(post.editRevisionCount).toBe(1); // NOT bumped
    const task = store.editTasks[0];
    expect(task.status).toBe("SUBMITTED"); // task re-open ALSO rolled back
    expect(store.events).toHaveLength(0); // no orphaned event
    expect(h.notify).not.toHaveBeenCalled();
  });

  it("NON-BRAND post deny STILL writes the revision event (source VA_BRAND, brandId null) + resets phase (test 17)", async () => {
    // OWNER DEBRAND: an ULTRA creator's own / community post has no brand, but
    // "Needs changes" must behave identically — the post resets to EDITING and a
    // durable VA_BRAND revision event is written (brandId null, so the per-brand
    // rollup excludes it while the per-creator rollup still counts it).
    seedPostRow();
    store.editTasks.push({
      id: "et-own",
      scheduledPostId: "sp-1",
      editorUserId: null,
      brandId: null,
      status: "SUBMITTED",
      revisionNote: null,
      editRevisionCount: 1,
      submittedAt: new Date(),
      lastNudgedAt: null,
      claimedAt: null,
    });

    const res = await requestBrandRevision(
      scopedPost({ campaignBrandId: null }),
      CREATORS,
      VA_USER_ID,
      "Tighten the intro",
    );

    expect(res).toEqual({ ok: true });
    const post = store.posts[0];
    expect(post.creativePhase).toBe("EDITING");
    expect(post.editorState).toBe("NOT_STARTED");
    expect(post.editRevisionCount).toBe(2);
    // The durable event is written with a NULL brandId (never dropped).
    expect(store.events).toHaveLength(1);
    expect(store.events[0]).toMatchObject({
      scheduledPostId: "sp-1",
      source: "VA_BRAND",
      note: "Tighten the intro",
      requestedByUserId: VA_USER_ID,
      brandId: null,
    });
  });

  it("guarded write MISS (concurrent decision moved the post) → 409, no task re-open", async () => {
    // The DB row is already SCHEDULED — the status-guarded updateMany matches 0.
    seedPostRow({ status: "SCHEDULED" });
    store.editTasks.push({
      id: "et-1",
      scheduledPostId: "sp-1",
      editorUserId: null,
      brandId: "brand-1",
      status: "SUBMITTED",
      revisionNote: null,
      editRevisionCount: 1,
      submittedAt: new Date(),
      claimedAt: null,
      lastNudgedAt: null,
    });

    const res = await requestBrandRevision(scopedPost(), CREATORS, VA_USER_ID, "too late");

    expect(res).toEqual({
      ok: false,
      status: 409,
      message: "Post is no longer pending approval",
    });
    // The task was never re-opened (rolled back with the 0-row guard).
    expect(store.editTasks[0].status).toBe("SUBMITTED");
    expect(mockPrisma.editTask.update).not.toHaveBeenCalled();
    expect(h.notify).not.toHaveBeenCalled();
    // The 0-row guard rejection must NEVER emit an event.
    expect(store.events).toHaveLength(0);
  });
});

describe("requestBrandRevision — A5 idempotent revision bump under concurrent NEEDS_CHANGES", () => {
  it("two revisions racing off the SAME snapshot bump editRevisionCount exactly once and re-open once", async () => {
    seedPostRow(); // editRevisionCount 1, status PENDING_APPROVAL
    store.editTasks.push({
      id: "et-1",
      scheduledPostId: "sp-1",
      editorUserId: null, // unclaimed → re-opens AVAILABLE
      brandId: "brand-1",
      status: "SUBMITTED",
      revisionNote: null,
      editRevisionCount: 1,
      submittedAt: new Date(),
      lastNudgedAt: new Date(),
      claimedAt: null,
    });

    // Both requests loaded the SAME snapshot (editRevisionCount 1) before either
    // committed — the classic double-submit / concurrent-decision race. The
    // REQUEST_REVISION patch does NOT move `status` out of PENDING_APPROVAL, so a
    // status-only guard would let BOTH through; only the editRevisionCount pin
    // stops the second.
    const snapshot = scopedPost();

    const first = await requestBrandRevision(snapshot, CREATORS, VA_USER_ID, "Recut the hook");
    expect(first).toEqual({ ok: true });

    const second = await requestBrandRevision(snapshot, CREATORS, VA_USER_ID, "Recut again");
    expect(second).toEqual({
      ok: false,
      status: 409,
      message: "Post is no longer pending approval",
    });

    // EXACTLY ONE bump — never 3, never a re-applied reset.
    const post = store.posts[0];
    expect(post.editRevisionCount).toBe(2);
    expect(post.creativePhase).toBe("EDITING");
    // The task re-opened exactly once and kept the FIRST note (second was a no-op).
    const task = store.editTasks[0];
    expect(task.status).toBe("AVAILABLE");
    expect(task.editRevisionCount).toBe(2);
    expect(task.revisionNote).toBe("Recut the hook");
    // The durable re-open ran once; the editor was notified once.
    expect(mockPrisma.editTask.update).toHaveBeenCalledTimes(1);
    expect(h.notify).toHaveBeenCalledTimes(1);
    // Two transactions were ATTEMPTED (one committed, one rolled back).
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(2);
    // EXACTLY ONE event — the loser's rolled-back attempt never wrote one.
    expect(store.events).toHaveLength(1);
    expect(store.events[0].note).toBe("Recut the hook");
  });
});
