/**
 * Ultra Inc 6b — editor POOL: mint / reopen(revision-note) / submit.
 *
 * Adversarial unit tests for lib/editor/pool.ts + lib/editor/pool-submit.ts.
 * These mock ONLY Prisma (an in-memory faithful store) and use the REAL
 * pure `planEditorTransition` so the FINISH transition is exercised for real.
 *
 * Focus (test-author area = mint-reopen-note):
 *  1. mintEditTask is idempotent — a RAW re-poll of the same footage unit
 *     (scheduledPostId unique) does NOT create a 2nd EditTask; the durable
 *     row snapshots creator/campaign/brand + editRevisionCount exactly.
 *  2. reopenEditTaskForRevision (Inc-4 NEEDS_CHANGES) re-opens the task
 *     carrying the VA revisionNote + bumped editRevisionCount so the editor
 *     SEES the feedback; CLAIMED stays with its editor, unclaimed → AVAILABLE,
 *     absent → a fresh AVAILABLE durable row is minted with the note.
 *  3. submitEditTask → SUBMITTED (+submittedAt) and drives the footage sm to
 *     FEEDBACK/DONE (reaches the VA queue). Exact transition + note asserted.
 *
 * Every assertion checks EXACT rows / status / counts / transitions — never
 * merely "does not throw". A should-pass test that fails on real code is a
 * REAL bug (reported, not weakened).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

// ── In-memory Prisma stores ────────────────────────────────────────────────
type Row = Record<string, unknown>;

const store = vi.hoisted(() => ({
  editTasks: [] as Row[],
  posts: [] as Row[],
  idSeq: 0,
}));

/** P2002-style unique-violation error (what Prisma throws on a dup insert). */
function p2002(): Error {
  return Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
}

/** Strict-equality where-matcher (all pool where-clauses are flat equality,
 *  including explicit `null`, e.g. editorUserId:null). */
function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([k, v]) => row[k] === v);
}

const mockPrisma = vi.hoisted(() => ({
  editTask: {
    create: vi.fn(async ({ data }: { data: Row; select?: Row }) => {
      // Enforce the scheduledPostId UNIQUE index (the idempotency key).
      if (
        store.editTasks.some(
          (t) => t.scheduledPostId === data.scheduledPostId,
        )
      ) {
        throw p2002();
      }
      const row: Row = {
        id: `et-${++store.idSeq}`,
        status: "AVAILABLE",
        editorUserId: null,
        campaignId: null,
        brandId: null,
        claimedAt: null,
        submittedAt: null,
        revisionNote: null,
        editRevisionCount: 0,
        lastNudgedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data,
      };
      store.editTasks.push(row);
      return { ...row };
    }),
    findUnique: vi.fn(
      async ({ where }: { where: Row }) =>
        store.editTasks.find((t) => matches(t, where)) ?? null,
    ),
    findFirst: vi.fn(
      async ({ where }: { where: Row }) =>
        store.editTasks.find((t) => matches(t, where)) ?? null,
    ),
    updateMany: vi.fn(
      async ({ where, data }: { where: Row; data: Row }) => {
        const hit = store.editTasks.filter((t) => matches(t, where));
        hit.forEach((t) => Object.assign(t, data, { updatedAt: new Date() }));
        return { count: hit.length };
      },
    ),
    update: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const row = store.editTasks.find((t) => matches(t, where));
      if (!row) throw new Error("Record to update not found.");
      Object.assign(row, data, { updatedAt: new Date() });
      return { ...row };
    }),
  },
  scheduledPost: {
    findUnique: vi.fn(async ({ where }: { where: Row }) => {
      const p = store.posts.find((r) => matches(r, { id: where.id }));
      if (!p) return null;
      // Emulate the `campaign: { select: { brandId } }` include.
      return { ...p, campaign: p.campaignId ? { brandId: p.brandId } : null };
    }),
    updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const hit = store.posts.filter((r) => matches(r, where));
      hit.forEach((r) => Object.assign(r, data));
      return { count: hit.length };
    }),
  },
  // Interactive transaction: run the callback against the SAME in-memory store,
  // but SNAPSHOT first so a throw inside the callback ROLLS BACK every write —
  // faithfully modelling Prisma's all-or-nothing $transaction semantics (which
  // the atomic submit relies on to never leave a SUBMITTED task behind a post
  // that failed to advance).
  $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
    const snapEdit = store.editTasks.map((r) => ({ ...r }));
    const snapPost = store.posts.map((r) => ({ ...r }));
    try {
      return await fn(mockPrisma);
    } catch (err) {
      store.editTasks.length = 0;
      store.editTasks.push(...snapEdit);
      store.posts.length = 0;
      store.posts.push(...snapPost);
      throw err;
    }
  }),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// REAL pure transition planner — no mock, so we test the actual FINISH patch.
import {
  mintEditTask,
  reopenEditTaskForRevision,
  submitEditTask,
} from "@/lib/editor/pool";

function seedPost(overrides: Row = {}): Row {
  const post: Row = {
    id: "sp-1",
    userId: "creator-1",
    campaignId: "camp-1",
    brandId: "brand-1",
    editRevisionCount: 0,
    editorState: "IN_PROGRESS",
    creativePhase: "EDITING",
    editStartedAt: new Date("2026-01-01T00:00:00Z"),
    editedByUserId: "editor-1",
    ...overrides,
  };
  store.posts.push(post);
  return post;
}

beforeEach(() => {
  store.editTasks.length = 0;
  store.posts.length = 0;
  store.idSeq = 0;
  vi.clearAllMocks();
});

// ─────────────────────────────────────────────────────────────────────────
// 1. mintEditTask — idempotency + exact snapshot
// ─────────────────────────────────────────────────────────────────────────
describe("mintEditTask — RAW-arrival mint (idempotent)", () => {
  it("mints exactly one AVAILABLE task snapshotting creator/campaign/brand + revisionCount", async () => {
    seedPost({ editRevisionCount: 2 });

    const res = await mintEditTask("sp-1");

    expect(res.created).toBe(true);
    expect(res.editTaskId).toBe("et-1");
    expect(store.editTasks).toHaveLength(1);

    const row = store.editTasks[0];
    expect(row.scheduledPostId).toBe("sp-1");
    expect(row.creatorUserId).toBe("creator-1"); // == post.userId, NOT post.id
    expect(row.campaignId).toBe("camp-1");
    expect(row.brandId).toBe("brand-1"); // denormalized from campaign.brandId
    expect(row.status).toBe("AVAILABLE");
    expect(row.editorUserId).toBeNull();
    expect(row.editRevisionCount).toBe(2); // carried from the post
  });

  it("is IDEMPOTENT: a RAW re-poll of the same footage unit does NOT create a 2nd task (P2002 → no-op)", async () => {
    seedPost();

    const first = await mintEditTask("sp-1");
    const second = await mintEditTask("sp-1"); // simulate re-poll

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.editTaskId).toBeNull();
    // The unique index must have blocked the duplicate — still exactly ONE row.
    expect(store.editTasks).toHaveLength(1);
    // create() WAS attempted twice (we rely on the DB unique index, not a
    // pre-read) — proves the atomic idempotency path, not a check-then-act race.
    expect(mockPrisma.editTask.create).toHaveBeenCalledTimes(2);
  });

  it("returns created:false and does NOT touch editTask when the post row is gone", async () => {
    const res = await mintEditTask("does-not-exist");

    expect(res).toEqual({ created: false, editTaskId: null });
    expect(mockPrisma.editTask.create).not.toHaveBeenCalled();
    expect(store.editTasks).toHaveLength(0);
  });

  it("snapshots brandId=null when the post has no campaign (Ultra row without brand link)", async () => {
    seedPost({ campaignId: null, brandId: null });

    const res = await mintEditTask("sp-1");

    expect(res.created).toBe(true);
    expect(store.editTasks[0].brandId).toBeNull();
    expect(store.editTasks[0].campaignId).toBeNull();
  });

  it("RETHROWS a non-unique DB error (does not silently swallow it as idempotent)", async () => {
    seedPost();
    mockPrisma.editTask.create.mockRejectedValueOnce(
      Object.assign(new Error("connection reset"), { code: "P1001" }),
    );

    await expect(mintEditTask("sp-1")).rejects.toThrow("connection reset");
  });
});

// ─────────────────────────────────────────────────────────────────────────
// 2. reopenEditTaskForRevision — persist the VA note so the editor sees WHY
// ─────────────────────────────────────────────────────────────────────────
describe("reopenEditTaskForRevision — Inc-4 NEEDS_CHANGES re-open", () => {
  it("re-opens an UNCLAIMED task back to AVAILABLE carrying the note + bumped count", async () => {
    // A SUBMITTED, unclaimed-style row (editor cleared) that VA bounced back.
    store.editTasks.push({
      id: "et-9",
      scheduledPostId: "sp-1",
      editorUserId: null,
      status: "SUBMITTED",
      revisionNote: null,
      editRevisionCount: 0,
      submittedAt: new Date(),
      lastNudgedAt: new Date(),
    });

    await reopenEditTaskForRevision("sp-1", "Fix the hook in the first 3s", 1);

    const row = store.editTasks[0];
    expect(row.status).toBe("AVAILABLE"); // no editor → back to the pool
    expect(row.revisionNote).toBe("Fix the hook in the first 3s"); // WHY persisted
    expect(row.editRevisionCount).toBe(1); // bumped
    expect(row.submittedAt).toBeNull(); // treated as fresh work
    expect(row.lastNudgedAt).toBeNull(); // stale-nudge cooldown reset
  });

  it("routes a CLAIMED task back to the SAME editor (stays CLAIMED, not thrown to the pool)", async () => {
    store.editTasks.push({
      id: "et-10",
      scheduledPostId: "sp-1",
      editorUserId: "editor-7", // still owns it
      status: "SUBMITTED",
      revisionNote: "old note",
      editRevisionCount: 1,
      submittedAt: new Date(),
      lastNudgedAt: null,
    });

    await reopenEditTaskForRevision("sp-1", "Color grade is too warm", 2);

    const row = store.editTasks[0];
    expect(row.status).toBe("CLAIMED"); // stays with its editor
    expect(row.editorUserId).toBe("editor-7"); // editor NOT cleared
    expect(row.revisionNote).toBe("Color grade is too warm");
    expect(row.editRevisionCount).toBe(2);
    expect(row.submittedAt).toBeNull();
  });

  it("mints a FRESH AVAILABLE durable row with the note when no task exists yet", async () => {
    seedPost({ userId: "creator-9", campaignId: "camp-9", brandId: "brand-9" });

    await reopenEditTaskForRevision("sp-1", "Add captions", 1);

    expect(store.editTasks).toHaveLength(1);
    const row = store.editTasks[0];
    expect(row.scheduledPostId).toBe("sp-1");
    expect(row.creatorUserId).toBe("creator-9");
    expect(row.campaignId).toBe("camp-9");
    expect(row.brandId).toBe("brand-9");
    expect(row.status).toBe("AVAILABLE");
    expect(row.revisionNote).toBe("Add captions"); // note carried onto the new row
    expect(row.editRevisionCount).toBe(1);
  });

  it("is a NO-OP when neither an EditTask nor the post row exists (nothing created)", async () => {
    await reopenEditTaskForRevision("ghost", "irrelevant", 3);

    expect(store.editTasks).toHaveLength(0);
    expect(mockPrisma.editTask.create).not.toHaveBeenCalled();
    expect(mockPrisma.editTask.update).not.toHaveBeenCalled();
  });

  it("persists a null note (VA declined without a written reason) without crashing", async () => {
    store.editTasks.push({
      id: "et-11",
      scheduledPostId: "sp-1",
      editorUserId: null,
      status: "SUBMITTED",
      revisionNote: "stale prior note",
      editRevisionCount: 0,
      submittedAt: new Date(),
      lastNudgedAt: null,
    });

    await reopenEditTaskForRevision("sp-1", null, 1);

    expect(store.editTasks[0].revisionNote).toBeNull(); // prior note cleared
    expect(store.editTasks[0].editRevisionCount).toBe(1);
    expect(store.editTasks[0].status).toBe("AVAILABLE");
  });
});

// ─────────────────────────────────────────────────────────────────────────
// 3. submitEditTask — SUBMITTED + drives the footage sm to FEEDBACK/DONE
// ─────────────────────────────────────────────────────────────────────────
describe("submitEditTask — pool submit reaches the VA queue", () => {
  const BRAND_A = "brand-1";
  const BRAND_B = "brand-2";

  function seedClaimedTask(overrides: Row = {}): Row {
    const t: Row = {
      id: "et-1",
      scheduledPostId: "sp-1",
      editorUserId: "editor-1",
      brandId: BRAND_A,
      status: "CLAIMED",
      submittedAt: null,
      ...overrides,
    };
    store.editTasks.push(t);
    return t;
  }

  it("flips CLAIMED→SUBMITTED and drives the post to FEEDBACK/DONE (VA-queue eligible)", async () => {
    seedClaimedTask();
    seedPost({ editorState: "IN_PROGRESS", creativePhase: "EDITING", footageApprovedAt: new Date() });

    const res = await submitEditTask("et-1", "editor-1", BRAND_A);

    expect(res).toEqual({ ok: true });

    const task = store.editTasks[0];
    expect(task.status).toBe("SUBMITTED");
    expect(task.submittedAt).toBeInstanceOf(Date); // stamped

    // The footage sm reached the VA approval queue via the reused FINISH:
    const post = store.posts[0];
    expect(post.editorState).toBe("DONE");
    expect(post.creativePhase).toBe("FEEDBACK"); // EDITING → FEEDBACK
    expect(post.editDoneAt).toBeInstanceOf(Date);
    expect(post.footageApprovedAt).toBeNull(); // new round invalidates old approval
  });

  it("IDOR: a different editor cannot submit someone else's CLAIMED task (403, no state change)", async () => {
    seedClaimedTask({ editorUserId: "editor-1" });
    seedPost();

    const res = await submitEditTask("et-1", "editor-INTRUDER", BRAND_A);

    expect(res).toEqual({
      ok: false,
      status: 403,
      message: "This task is not assigned to you.",
    });
    // The task must be UNTOUCHED — still CLAIMED by the rightful editor.
    expect(store.editTasks[0].status).toBe("CLAIMED");
    expect(store.editTasks[0].submittedAt).toBeNull();
    // And the footage sm must NOT have advanced.
    expect(store.posts[0].editorState).toBe("IN_PROGRESS");
    expect(store.posts[0].creativePhase).toBe("EDITING");
  });

  it("returns 404 for a task that does not exist", async () => {
    const res = await submitEditTask("nope", "editor-1", BRAND_A);
    expect(res).toEqual({ ok: false, status: 404, message: "Task not found." });
  });

  it("returns 409 (not 200/double-submit) when the task is already SUBMITTED by me", async () => {
    seedClaimedTask({ status: "SUBMITTED", submittedAt: new Date("2026-01-01") });
    seedPost();

    const res = await submitEditTask("et-1", "editor-1", BRAND_A);

    expect(res).toEqual({
      ok: false,
      status: 409,
      message: "Task is no longer in progress.",
    });
    // Idempotency guard: the original submittedAt must NOT be overwritten and
    // the post must NOT be re-driven.
    expect(store.editTasks[0].submittedAt).toEqual(new Date("2026-01-01"));
  });

  it("self-starts a revision-reset post (NOT_STARTED→…→DONE) and credits the SUBMITTING editor", async () => {
    seedClaimedTask({ editorUserId: "editor-2" });
    // A reopened revision left the post at NOT_STARTED in EDITING.
    seedPost({
      editorState: "NOT_STARTED",
      creativePhase: "EDITING",
      editStartedAt: null,
      editedByUserId: null,
      footageApprovedAt: null,
    });

    const res = await submitEditTask("et-1", "editor-2", BRAND_A);

    expect(res).toEqual({ ok: true });
    const post = store.posts[0];
    expect(post.editorState).toBe("DONE"); // self-start THEN finish
    expect(post.creativePhase).toBe("FEEDBACK");
    expect(post.editStartedAt).toBeInstanceOf(Date); // self-start stamp
    expect(post.editedByUserId).toBe("editor-2"); // the submitting editor is credited
    expect(post.editDoneAt).toBeInstanceOf(Date);
  });

  // ── FIX 1 (cross-org submit IDOR) ─────────────────────────────────────────
  it("FIX 1 — an editor acting under brand A CANNOT submit a task CLAIMED by them in brand B (404, no transition)", async () => {
    // The editor's own id holds this claim, but the task lives in brand B while
    // they are acting under brand A. Brand-scoping the claim + the existence
    // lookup means it looks identical to a missing task (404) — no leak.
    seedClaimedTask({ editorUserId: "editor-1", brandId: BRAND_B });
    seedPost({ editorState: "IN_PROGRESS", creativePhase: "EDITING" });

    const res = await submitEditTask("et-1", "editor-1", BRAND_A);

    expect(res).toEqual({ ok: false, status: 404, message: "Task not found." });
    // The brand-B task is UNTOUCHED — still CLAIMED, never SUBMITTED.
    expect(store.editTasks[0].status).toBe("CLAIMED");
    expect(store.editTasks[0].submittedAt).toBeNull();
    expect(store.editTasks[0].editorUserId).toBe("editor-1");
    // The brand-B post never transitioned to FEEDBACK.
    expect(store.posts[0].editorState).toBe("IN_PROGRESS");
    expect(store.posts[0].creativePhase).toBe("EDITING");
  });

  // ── FIX 3 (submit must be atomic) ─────────────────────────────────────────
  it("FIX 3b — a post already at FEEDBACK (mid-edit phase drift) COMMITS idempotently and normalizes editorState → DONE", async () => {
    // Codex re-gate finding #3: FEEDBACK+IN_PROGRESS used to 409 forever,
    // permanently wedging the task (un-submittable, un-releasable). The work
    // product already advanced past editing — submit must commit + normalize.
    seedClaimedTask({ editorUserId: "editor-1" });
    seedPost({
      editorState: "IN_PROGRESS",
      creativePhase: "FEEDBACK",
      editStartedAt: new Date("2026-01-01T00:00:00Z"),
      editedByUserId: "editor-1",
      editDoneAt: null,
      footageApprovedAt: new Date("2026-01-02T00:00:00Z"),
    });

    const res = await submitEditTask("et-1", "editor-1", BRAND_A);

    expect(res).toEqual({ ok: true });
    // Both sides committed together: task SUBMITTED, post normalized to DONE.
    const task = store.editTasks[0];
    expect(task.status).toBe("SUBMITTED");
    expect(task.submittedAt).toBeInstanceOf(Date);
    const post = store.posts[0];
    expect(post.creativePhase).toBe("FEEDBACK");
    expect(post.editorState).toBe("DONE");
    expect(post.editDoneAt).toBeInstanceOf(Date);
    // Prior approval stamp untouched by the normalization.
    expect(post.footageApprovedAt).toEqual(new Date("2026-01-02T00:00:00Z"));
  });

  it("FIX 3 — a genuinely non-submittable post (pre-editing phase) → 409 and the SUBMITTED flip ROLLS BACK", async () => {
    seedClaimedTask({ editorUserId: "editor-1" });
    // FILMING is before the edit stage: FINISH is rejected, no FEEDBACK
    // normalization applies, and the task flip must roll back atomically.
    seedPost({
      editorState: "NOT_STARTED",
      creativePhase: "FILMING",
      editStartedAt: null,
      editedByUserId: null,
      editDoneAt: null,
    });

    const res = await submitEditTask("et-1", "editor-1", BRAND_A);

    expect(res).toEqual({
      ok: false,
      status: 409,
      message: "This video is no longer in a submittable state.",
    });
    // ATOMIC: the EditTask was NOT left SUBMITTED — the flip rolled back.
    const task = store.editTasks[0];
    expect(task.status).toBe("CLAIMED");
    expect(task.submittedAt).toBeNull();
    // The post is untouched (no half-write).
    const post = store.posts[0];
    expect(post.editorState).toBe("NOT_STARTED");
    expect(post.creativePhase).toBe("FILMING");
    expect(post.editDoneAt).toBeNull();
  });

  it("FIX 3 — the happy path commits BOTH writes in one transaction (task SUBMITTED AND post FEEDBACK/DONE)", async () => {
    seedClaimedTask({ editorUserId: "editor-1" });
    seedPost({ editorState: "IN_PROGRESS", creativePhase: "EDITING" });

    const res = await submitEditTask("et-1", "editor-1", BRAND_A);

    expect(res).toEqual({ ok: true });
    // Exactly one transaction wrapped the whole submit.
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    // Both sides landed together.
    expect(store.editTasks[0].status).toBe("SUBMITTED");
    expect(store.editTasks[0].submittedAt).toBeInstanceOf(Date);
    expect(store.posts[0].editorState).toBe("DONE");
    expect(store.posts[0].creativePhase).toBe("FEEDBACK");
  });
});
