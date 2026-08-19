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
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// ── In-memory Prisma stores ────────────────────────────────────────────────
type Row = Record<string, unknown>;

const store = vi.hoisted(() => ({
  editTasks: [] as Row[],
  posts: [] as Row[],
  breaks: [] as Row[],
  idSeq: 0,
}));

/** P2002-style unique-violation error (what Prisma throws on a dup insert). */
function p2002(): Error {
  return Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
}

/** Where-matcher: flat equality (including explicit `null`, e.g.
 *  editorUserId:null) plus the `{ in }` operator the multi-seat
 *  brandId scoping now uses (submitEditTask / classifyClaimMiss). */
function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (v !== null && typeof v === "object" && "in" in (v as Row)) {
      return ((v as Row).in as unknown[]).includes(row[k]);
    }
    return row[k] === v;
  });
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
    // Prefix-collision probe for mintUltraScriptPostId: supports the exact
    // `{ id: { startsWith } }` shape the importer + the mint use.
    findFirst: vi.fn(async ({ where }: { where: Row }) => {
      const idClause = where.id as { startsWith?: string } | undefined;
      const sw =
        idClause && typeof idClause === "object" ? idClause.startsWith : undefined;
      if (typeof sw === "string") {
        return (
          store.posts.find(
            (r) => typeof r.id === "string" && (r.id as string).startsWith(sw),
          ) ?? null
        );
      }
      return store.posts.find((r) => matches(r, where)) ?? null;
    }),
    updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const hit = store.posts.filter((r) => matches(r, where));
      hit.forEach((r) => Object.assign(r, data));
      return { count: hit.length };
    }),
  },
  // DE2: reopenEditTaskForRevision verifies the claimed editor still holds an
  // active EDITOR/HEAD_EDITOR seat before routing a revision to them. Default:
  // still a member (tests that exercise the departed-editor path override it).
  brandTeamMember: {
    findFirst: vi.fn(async () => ({ id: "m-active" }) as Row | null),
  },
  // F1/F2: the submit now locks the ScheduledPost row (SELECT … FOR UPDATE) and
  // closes/accounts EditBreak rows. The lock is a no-op read; editBreak defaults
  // to "no breaks" (tests that exercise accounting seed store.breaks).
  $queryRaw: vi.fn(async () => []),
  editBreak: {
    updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const open = store.breaks.filter(
        (b) =>
          b.scheduledPostId === where.scheduledPostId && b.endedAt === null,
      );
      open.forEach((b) => Object.assign(b, data));
      return { count: open.length };
    }),
    findMany: vi.fn(async ({ where }: { where: Row }) => {
      const gte = (where.startedAt as { gte?: Date } | undefined)?.gte;
      return store.breaks.filter(
        (b) =>
          b.scheduledPostId === where.scheduledPostId &&
          b.endedAt !== null &&
          (gte == null || (b.startedAt as Date).getTime() >= gte.getTime()),
      );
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
    const snapBreak = store.breaks.map((r) => ({ ...r }));
    try {
      return await fn(mockPrisma);
    } catch (err) {
      store.editTasks.length = 0;
      store.editTasks.push(...snapEdit);
      store.posts.length = 0;
      store.posts.push(...snapPost);
      store.breaks.length = 0;
      store.breaks.push(...snapBreak);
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
  generateRugcCode,
  mintUltraScriptPostId,
  rugcCode,
  RUGC_ID_MINT_MAX_ATTEMPTS,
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
    editNetMs: 0, // F2: accumulator base (columns default 0)
    editBreakCount: 0,
    ...overrides,
  };
  store.posts.push(post);
  return post;
}

/** Seed a break for sp-1 (F2 accounting tests). */
function seedBreak(startedAt: Date, endedAt: Date | null): Row {
  const b: Row = { id: `brk-${++store.idSeq}`, scheduledPostId: "sp-1", startedAt, endedAt };
  store.breaks.push(b);
  return b;
}

beforeEach(() => {
  store.editTasks.length = 0;
  store.posts.length = 0;
  store.breaks.length = 0;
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

  it("DE4 fail-closed: a NULL-brand row is NEVER minted (an org-less task is a permanent pool phantom)", async () => {
    // Before DE4 this minted an AVAILABLE task with brandId=null — invisible to
    // the org pool read (filters on brandId) AND unacceptable (accept filters on
    // brandId) YET counted forever in the global stale-unclaimed admin alert.
    seedPost({ campaignId: null, brandId: null });

    const res = await mintEditTask("sp-1");

    expect(res).toEqual({ created: false, editTaskId: null, reason: "no-brand" });
    expect(store.editTasks).toHaveLength(0);
    // Fail-closed BEFORE the insert — never even attempts to create the row.
    expect(mockPrisma.editTask.create).not.toHaveBeenCalled();
  });

  it("DE4: a post whose campaign has a null brandId is ALSO fail-closed (not just missing campaign)", async () => {
    seedPost({ campaignId: "camp-x", brandId: null }); // campaign exists, brand link null

    const res = await mintEditTask("sp-1");

    expect(res.created).toBe(false);
    expect(res.reason).toBe("no-brand");
    expect(store.editTasks).toHaveLength(0);
    expect(mockPrisma.editTask.create).not.toHaveBeenCalled();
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

  it("is a NO-OP when the post EXISTS but has NO pool task yet — never mints a phantom Ultra task for a non-Ultra post", async () => {
    // Pool tasks are minted ONLY for Ultra rows (pool-mint gates on plan=ULTRA).
    // A non-Ultra / manually-created post can still reach the VA queue via the
    // ungated per-creator editor flow — but re-open must NOT conjure a task for
    // it. A phantom AVAILABLE row would surface to the org's pool editors AND
    // inflate the GLOBAL stale-unclaimed admin alert with work nothing clears.
    seedPost({ userId: "creator-9", campaignId: "camp-9", brandId: "brand-9" });

    await reopenEditTaskForRevision("sp-1", "Add captions", 1);

    expect(store.editTasks).toHaveLength(0); // NO task created
    expect(mockPrisma.editTask.create).not.toHaveBeenCalled();
    expect(mockPrisma.editTask.update).not.toHaveBeenCalled();
  });

  it("STALE-CLOCK: routing back to CLAIMED RESETS claimedAt so a >6h-old claim isn't instantly false-nudged", async () => {
    // The task was CLAIMED long before the VA bounced it back. The 6h stale-claim
    // sweep (stale-nudge.ts) keys on `claimedAt < now-6h`; if re-open leaves the
    // original claim time, the very next 5-min tick fires a false "you claimed
    // this over 6 hours ago" nudge on fresh revision work.
    const staleClaim = new Date("2026-07-08T00:00:00.000Z");
    store.editTasks.push({
      id: "et-12",
      scheduledPostId: "sp-1",
      editorUserId: "editor-7", // still owns it → CLAIMED route
      status: "SUBMITTED",
      revisionNote: "old note",
      editRevisionCount: 1,
      submittedAt: new Date(),
      claimedAt: staleClaim,
      lastNudgedAt: null,
    });

    const before = Date.now();
    await reopenEditTaskForRevision("sp-1", "Recut the intro", 2);
    const after = Date.now();

    const row = store.editTasks[0];
    expect(row.status).toBe("CLAIMED");
    expect(row.editorUserId).toBe("editor-7");
    expect(row.claimedAt).toBeInstanceOf(Date);
    // Reset to the revision moment — NOT the original claim time.
    expect((row.claimedAt as Date).getTime()).not.toBe(staleClaim.getTime());
    expect((row.claimedAt as Date).getTime()).toBeGreaterThanOrEqual(before);
    expect((row.claimedAt as Date).getTime()).toBeLessThanOrEqual(after);
    expect(row.lastNudgedAt).toBeNull(); // cooldown reset too
  });

  it("does NOT touch claimedAt on the AVAILABLE route (no editor holds it)", async () => {
    // The stale-claim sweep only nudges status=CLAIMED, so an AVAILABLE row's
    // claimedAt is inert — leave it exactly as-is (only the CLAIMED route resets).
    const priorClaim = new Date("2026-06-01T00:00:00.000Z");
    store.editTasks.push({
      id: "et-13",
      scheduledPostId: "sp-1",
      editorUserId: null, // no editor → AVAILABLE route
      status: "SUBMITTED",
      revisionNote: null,
      editRevisionCount: 0,
      submittedAt: new Date(),
      claimedAt: priorClaim,
      lastNudgedAt: new Date(),
    });

    await reopenEditTaskForRevision("sp-1", "Back to the pool", 1);

    const row = store.editTasks[0];
    expect(row.status).toBe("AVAILABLE");
    expect(row.claimedAt).toEqual(priorClaim); // untouched on the AVAILABLE route
    expect(row.lastNudgedAt).toBeNull(); // still cleared for the queue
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

  // ── DE2: never route a revision to a DEPARTED editor ──────────────────────
  it("DE2: a DEPARTED editor's revision is thrown back to the pool (AVAILABLE, editor detached, note kept)", async () => {
    // The editor who held this task has LEFT the org. Routing the revision to
    // them (CLAIMED) would hide it (the pool hides CLAIMED) and nudge someone who
    // is gone. It must re-open AVAILABLE so any editor can pick up the revision.
    mockPrisma.brandTeamMember.findFirst.mockResolvedValueOnce(null); // no seat
    const staleClaim = new Date("2026-07-01T00:00:00.000Z");
    store.editTasks.push({
      id: "et-dep",
      scheduledPostId: "sp-1",
      editorUserId: "editor-gone",
      brandId: "brand-1",
      status: "SUBMITTED",
      revisionNote: "old",
      editRevisionCount: 1,
      submittedAt: new Date(),
      claimedAt: staleClaim,
      lastNudgedAt: new Date(),
    });

    await reopenEditTaskForRevision("sp-1", "Fix the pacing", 2);

    const row = store.editTasks[0];
    expect(row.status).toBe("AVAILABLE"); // back to the pool, not routed invisibly
    expect(row.editorUserId).toBeNull(); // departed editor detached
    expect(row.claimedAt).toBeNull(); // stale-claim clock cleared
    expect(row.revisionNote).toBe("Fix the pacing"); // the WHY survives
    expect(row.editRevisionCount).toBe(2);
    expect(row.submittedAt).toBeNull();
    // The seat was verified against the task's brand + the departed editor.
    expect(mockPrisma.brandTeamMember.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          brandId: "brand-1",
          userId: "editor-gone",
          role: { in: ["EDITOR", "HEAD_EDITOR"] },
        }),
      }),
    );
  });

  it("DE2: an ACTIVE editor's revision stays CLAIMED with them (claimedAt reset) — unchanged routing", async () => {
    mockPrisma.brandTeamMember.findFirst.mockResolvedValueOnce({ id: "m-1" }); // still a seat
    const staleClaim = new Date("2026-07-01T00:00:00.000Z");
    store.editTasks.push({
      id: "et-live",
      scheduledPostId: "sp-1",
      editorUserId: "editor-live",
      brandId: "brand-1",
      status: "SUBMITTED",
      revisionNote: "old",
      editRevisionCount: 1,
      submittedAt: new Date(),
      claimedAt: staleClaim,
      lastNudgedAt: null,
    });

    const before = Date.now();
    await reopenEditTaskForRevision("sp-1", "Tighten the CTA", 2);
    const after = Date.now();

    const row = store.editTasks[0];
    expect(row.status).toBe("CLAIMED"); // stays with the active editor
    expect(row.editorUserId).toBe("editor-live"); // NOT detached
    expect(row.revisionNote).toBe("Tighten the CTA");
    expect(row.editRevisionCount).toBe(2);
    // claimedAt reset to the revision moment (not the original stale claim).
    expect((row.claimedAt as Date).getTime()).not.toBe(staleClaim.getTime());
    expect((row.claimedAt as Date).getTime()).toBeGreaterThanOrEqual(before);
    expect((row.claimedAt as Date).getTime()).toBeLessThanOrEqual(after);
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

    const res = await submitEditTask("et-1", "editor-1", [BRAND_A]);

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

    const res = await submitEditTask("et-1", "editor-INTRUDER", [BRAND_A]);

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
    const res = await submitEditTask("nope", "editor-1", [BRAND_A]);
    expect(res).toEqual({ ok: false, status: 404, message: "Task not found." });
  });

  it("returns 409 (not 200/double-submit) when the task is already SUBMITTED by me", async () => {
    seedClaimedTask({ status: "SUBMITTED", submittedAt: new Date("2026-01-01") });
    seedPost();

    const res = await submitEditTask("et-1", "editor-1", [BRAND_A]);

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

    const res = await submitEditTask("et-1", "editor-2", [BRAND_A]);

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

    const res = await submitEditTask("et-1", "editor-1", [BRAND_A]);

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

    const res = await submitEditTask("et-1", "editor-1", [BRAND_A]);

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

    const res = await submitEditTask("et-1", "editor-1", [BRAND_A]);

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

    const res = await submitEditTask("et-1", "editor-1", [BRAND_A]);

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

// ─────────────────────────────────────────────────────────────────────────
// 3b. submitEditTask — F2 net-time accounting on the LOCKED row (post-#714)
//
// Before F2 a successful submit wrote editNetMs / editBreakCount = 0 (it never
// read the accumulators nor closed breaks). These pin the real accumulation:
// prior + (now − start − Σ breaks), the self-start stamp used as the base, and
// the FEEDBACK-normalizer branch running the SAME close+accumulate path.
// ─────────────────────────────────────────────────────────────────────────
describe("submitEditTask — F2 net-time accounting on the locked row", () => {
  const BRAND_A = "brand-1";
  const FIXED = new Date("2026-07-08T12:00:00.000Z");
  const MIN = 60_000;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED); // freeze the submit's `now` so net math is EXACT
  });
  afterEach(() => {
    vi.useRealTimers();
  });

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

  it("accepted task: editNetMs = prior + (now − start − Σ closed breaks); editBreakCount accumulates", async () => {
    seedClaimedTask();
    const start = new Date(FIXED.getTime() - 30 * MIN); // 30m gross this round
    seedPost({
      editorState: "IN_PROGRESS",
      creativePhase: "EDITING",
      editStartedAt: start,
      editNetMs: 3 * MIN, // prior accumulated total
      editBreakCount: 2,
    });
    // one 5-minute CLOSED break inside the session
    seedBreak(new Date(FIXED.getTime() - 25 * MIN), new Date(FIXED.getTime() - 20 * MIN));

    const res = await submitEditTask("et-1", "editor-1", [BRAND_A]);
    expect(res).toEqual({ ok: true });

    const post = store.posts[0];
    expect(post.editorState).toBe("DONE");
    expect(post.creativePhase).toBe("FEEDBACK");
    // net this round = 30m − 5m = 25m; total = 3m prior + 25m = 28m.
    expect(post.editNetMs).toBe(28 * MIN);
    expect(post.editBreakCount).toBe(3); // 2 prior + 1 this round
  });

  it("self-start path nets from the STAMPED start (net 0, no breaks) — never writes NaN/negative", async () => {
    seedClaimedTask({ editorUserId: "editor-2" });
    // A revision reset left the post NOT_STARTED with a null start.
    seedPost({
      editorState: "NOT_STARTED",
      creativePhase: "EDITING",
      editStartedAt: null,
      editedByUserId: null,
      editNetMs: 0,
      editBreakCount: 0,
    });

    const res = await submitEditTask("et-1", "editor-2", [BRAND_A]);
    expect(res).toEqual({ ok: true });

    const post = store.posts[0];
    expect(post.editStartedAt).toEqual(FIXED); // self-start stamped `now`
    expect(post.editedByUserId).toBe("editor-2");
    // net = now − now = 0, no breaks → total stays 0 (NOT the raw null-start bug).
    expect(post.editNetMs).toBe(0);
    expect(post.editBreakCount).toBe(0);
  });

  it("FEEDBACK-normalizer branch ALSO closes an open break + accumulates (no second bypass)", async () => {
    // Row drifted to FEEDBACK while still IN_PROGRESS → the normalizer path.
    seedClaimedTask();
    const start = new Date(FIXED.getTime() - 40 * MIN);
    seedPost({
      editorState: "IN_PROGRESS",
      creativePhase: "FEEDBACK",
      editStartedAt: start,
      editNetMs: MIN, // 1m prior
      editBreakCount: 1,
    });
    // an OPEN break [now−10m, —] must be closed to now and its 10m netted out.
    seedBreak(new Date(FIXED.getTime() - 10 * MIN), null);

    const res = await submitEditTask("et-1", "editor-1", [BRAND_A]);
    expect(res).toEqual({ ok: true });

    const post = store.posts[0];
    expect(post.editorState).toBe("DONE");
    expect(post.creativePhase).toBe("FEEDBACK");
    // net = 40m gross − 10m break = 30m; total = 1m + 30m = 31m; count 1+1 = 2.
    expect(post.editNetMs).toBe(31 * MIN);
    expect(post.editBreakCount).toBe(2);
    // the open break was persisted CLOSED at now (no orphan on the DONE row).
    expect(store.breaks[0].endedAt).toEqual(FIXED);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// 4. mintUltraScriptPostId — genuinely-unique RUGC code (Inc-8 CRITICAL)
//
// The Drive READY importer resolves a file to its script row PURELY by
// `id startsWith <parsed 6-char code>` (lib/drive/ready-import.ts). A bare cuid
// id's first 6 chars are a ~46s time bucket, so every row in one script-drop
// shared a prefix → the importer saw >1 candidate and fail-closed-HELD every
// READY file forever. The mint now gives each row a unique unambiguous code
// prefix (DB-collision retried), keeping the DERIVED display code intact so
// existing prod codes stay valid.
// ─────────────────────────────────────────────────────────────────────────
describe("mintUltraScriptPostId — unique RUGC code prefix", () => {
  it("generateRugcCode draws 6 chars ONLY from the unambiguous alphabet (never 0/1/i/l/o)", () => {
    for (let i = 0; i < 500; i += 1) {
      const code = generateRugcCode();
      expect(code).toHaveLength(6);
      expect(code).toMatch(/^[23456789abcdefghjkmnpqrstuvwxyz]{6}$/);
      expect(code).not.toMatch(/[01ilo]/); // the removed ambiguous glyphs
    }
  });

  it("mints id = <unique code><cuid2 tail>; the DERIVED display code round-trips to the mint", async () => {
    // No existing row → no prefix collision → the first draw wins on probe #1.
    const id = await mintUltraScriptPostId(() => "abcdef");

    expect(id.startsWith("abcdef")).toBe(true);
    expect(id.length).toBeGreaterThan(6); // a high-entropy tail was appended
    // The whole contract hinges on this: the importer matches `id startsWith
    // code` and the queue derives the SAME code back for display.
    expect(rugcCode(id)).toBe("RUGC-ABCDEF");
    expect(mockPrisma.scheduledPost.findFirst).toHaveBeenCalledTimes(1);
    expect(mockPrisma.scheduledPost.findFirst).toHaveBeenCalledWith({
      where: { id: { startsWith: "abcdef" } },
      select: { id: true },
    });
  });

  it("RETRIES past a DB prefix collision so two same-tick rows get DISTINCT codes", async () => {
    // Row #1 already minted with the `abcdef` prefix (same drop, same tick).
    store.posts.push({ id: "abcdefZZZZZZZZ", userId: "creator-1" });
    // Row #2's first draw collides with it; its second draw is free.
    const draws = ["abcdef", "ghjkmn"];
    let n = 0;
    const id = await mintUltraScriptPostId(() => draws[n++] as string);

    expect(id.startsWith("ghjkmn")).toBe(true); // retried onto the free code
    expect(id.startsWith("abcdef")).toBe(false);
    // Two probes: collide on abcdef, then confirm ghjkmn is free.
    expect(mockPrisma.scheduledPost.findFirst).toHaveBeenCalledTimes(2);
    // Distinct DISPLAY codes — the collision that HELD every READY file is gone.
    expect(rugcCode("abcdefZZZZZZZZ")).not.toBe(rugcCode(id));
  });

  it("FAIL-CLOSED: throws (never mints a colliding code) when every draw collides", async () => {
    store.posts.push({ id: "abcdefTAILTAIL", userId: "creator-1" });
    // Always draw the one prefix that is already taken → never resolves free.
    await expect(mintUltraScriptPostId(() => "abcdef")).rejects.toThrow(
      /no unique RUGC code/,
    );
    // Bounded retry budget — it stopped rather than spinning forever.
    expect(mockPrisma.scheduledPost.findFirst).toHaveBeenCalledTimes(
      RUGC_ID_MINT_MAX_ATTEMPTS,
    );
  });
});
