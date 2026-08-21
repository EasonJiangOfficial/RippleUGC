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
      // @@unique([scheduledPostId, revisionNumber]), with POSTGRES NULL
      // SEMANTICS: NULLs are DISTINCT, so any number of legacy (unnumbered)
      // rows coexist on one post and the index constrains only the numbered
      // ones. Modelling that here is the whole point — a mock that treated
      // NULL as a value would make the legacy rows look illegal.
      if (
        data.revisionNumber != null &&
        store.events.some(
          (e) =>
            e.scheduledPostId === data.scheduledPostId &&
            e.revisionNumber === data.revisionNumber,
        )
      ) {
        throw Object.assign(
          new Error(
            "Unique constraint failed on the fields: (`scheduledPostId`,`revisionNumber`)",
          ),
          {
            code: "P2002",
            meta: { target: ["scheduledPostId", "revisionNumber"] },
          },
        );
      }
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
    // The editor's delivered cut — what this round sends back, recorded on the
    // ledger row as `supersededVideoId`.
    editedVideoId: "edited-cut-1",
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

describe("requestBrandRevision — atomic post transition + revision ledger", () => {
  it("EVENT-WRITE FAILURE rolls the WHOLE revision back: post STILL PENDING_APPROVAL, no event, retryable 409", async () => {
    seedPostRow();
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
    expect(store.events).toHaveLength(0); // no orphaned event
    expect(h.notify).not.toHaveBeenCalled();
  });

  it("NON-BRAND post deny STILL writes the revision event (source VA_BRAND, brandId null) + resets phase (test 17)", async () => {
    // OWNER DEBRAND: a creator's own / community post has no brand, but
    // "Needs changes" must behave identically — the post resets to EDITING and a
    // durable VA_BRAND revision event is written (brandId null, so the per-brand
    // rollup excludes it while the per-creator rollup still counts it).
    seedPostRow();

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

  it("guarded write MISS (concurrent decision moved the post) → 409", async () => {
    // The DB row is already SCHEDULED — the status-guarded updateMany matches 0.
    seedPostRow({ status: "SCHEDULED" });

    const res = await requestBrandRevision(scopedPost(), CREATORS, VA_USER_ID, "too late");

    expect(res).toEqual({
      ok: false,
      status: 409,
      message: "Post is no longer pending approval",
    });
    expect(h.notify).not.toHaveBeenCalled();
    // The 0-row guard rejection must NEVER emit an event.
    expect(store.events).toHaveLength(0);
  });

  // ── The NUMBERED ledger ───────────────────────────────────────────────────

  it("stamps the round number AND the cut it rejects, in the same transaction as the bump", async () => {
    seedPostRow();

    const res = await requestBrandRevision(scopedPost(), CREATORS, VA_USER_ID, "Recut");

    expect(res).toEqual({ ok: true });
    // The column and the row agree: both say round 2.
    expect(store.posts[0].editRevisionCount).toBe(2);
    expect(store.events).toHaveLength(1);
    expect(store.events[0]).toMatchObject({
      revisionNumber: 2,
      supersededVideoId: "edited-cut-1",
    });
  });

  it("DOUBLE SUBMIT: the second round hits the unique index → 409, and the WHOLE revision rolls back", async () => {
    seedPostRow();
    // Round 2 already opened (the winner of the race committed first).
    store.events.push({
      id: "ev-existing",
      scheduledPostId: "sp-1",
      source: "VA_BRAND",
      revisionNumber: 2,
      createdAt: new Date(),
    });

    const res = await requestBrandRevision(scopedPost(), CREATORS, VA_USER_ID, "again");

    // A conflict, not a crash, and not a silently swallowed second round.
    expect(res).toEqual({
      ok: false,
      status: 409,
      message: "This revision was already sent.",
    });
    // Rolled back: the count never double-bumped and no second row survives.
    expect(store.posts[0].editRevisionCount).toBe(1);
    expect(store.posts[0].status).toBe("PENDING_APPROVAL");
    expect(store.events).toHaveLength(1);
    expect(h.notify).not.toHaveBeenCalled();
  });

  it("LEGACY rows stay legal: many revisionNumber=NULL rows coexist, and a new numbered round still commits", async () => {
    // NULL means "written before numbering existed" — NOT round 0 and NOT round
    // 1. These rows are deliberately never backfilled, so they must keep
    // sitting on the same post without colliding with each other or with the
    // numbered rows written from now on.
    seedPostRow();
    store.events.push(
      { id: "ev-old-1", scheduledPostId: "sp-1", source: "VA_BRAND", revisionNumber: null, createdAt: new Date() },
      { id: "ev-old-2", scheduledPostId: "sp-1", source: "CREATOR", revisionNumber: null, createdAt: new Date() },
    );

    const res = await requestBrandRevision(scopedPost(), CREATORS, VA_USER_ID, "Recut");

    expect(res).toEqual({ ok: true });
    expect(store.events).toHaveLength(3);
    // The two legacy rows are untouched and still unnumbered — nothing
    // renumbered them, and nothing read them as 0 or 1.
    expect(store.events.filter((e) => e.revisionNumber === null)).toHaveLength(2);
    // The new row is numbered from editRevisionCount, NOT from the row count:
    // three rows exist, and the round is 2 because the COLUMN said 1.
    expect(store.events[2]).toMatchObject({ revisionNumber: 2 });
  });
});
