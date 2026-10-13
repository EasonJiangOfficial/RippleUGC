/**
 * ADVERSARIAL integration tests for PATCH /api/editor/videos/[id].
 *
 * These go beyond the neighboring workflow-route.test.ts by PINNING EXACT
 * numbers (fake timers freeze `now`, so editNetMs / editBreakCount are fully
 * determined) and by hammering the security + break-durability rails:
 *
 *  - IDOR (critical, negative): PAUSE / RESUME / FINISH on a post whose creator
 *    is NOT in the editor's assigned set → 403 AND absolutely no write of any
 *    kind (no scheduledPost write, no editBreak read/create/update, no $tx).
 *  - PAUSE without START → 409 and NO break row.
 *  - RESUME closes EXACTLY the one open break (updateMany scoped to endedAt=null)
 *    and stamps endedAt === now; opens nothing; touches no scheduledPost row.
 *  - break rows carry the EXACT timestamps (startedAt === now) + revision snapshot.
 *  - FINISH net math: editNetMs = (finish − start) − Σ closed breaks, with an
 *    OPEN break at finish time counted as [start,now] — EXACT ms, not `>`.
 *  - revision-cycle accumulation: a second FINISH ADDS its round's net onto the
 *    stored editNetMs (never recomputes from the volatile stamps).
 *  - open-break uniqueness race: a P2002 from the partial-unique index is
 *    swallowed as already-paused (200, no throw).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireEditor = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/auth", () => ({
  requireEditor: () => mockRequireEditor(),
}));

const mockPrisma = vi.hoisted(() => ({
  scheduledPost: { findUnique: vi.fn(), updateMany: vi.fn() },
  video: { findUnique: vi.fn() },
  editBreak: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    updateMany: vi.fn(),
  },
  postEditDelivery: {
    findFirst: vi.fn(),
    aggregate: vi.fn(),
    create: vi.fn(),
  },
  // F1: PAUSE/RESUME/FINISH now lock the post row (SELECT … FOR UPDATE) inside
  // the transaction before any break read/write — see lockEditPostRow.
  $queryRaw: vi.fn(),
  $transaction: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { PATCH } from "@/app/api/editor/videos/[id]/route";

const FIXED = new Date("2026-07-06T12:00:00.000Z");
const MIN = 60_000;

const editorOk = {
  userId: "editor-1",
  brandId: "org-1",
  creatorUserIds: ["creator-a", "creator-b"],
  error: null,
};

function req(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/editor/videos/post-1", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const params = { params: Promise.resolve({ id: "post-1" }) };

function post(over: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    userId: "creator-a", // assigned
    publishTransport: null,
    creativePhase: "EDITING",
    // A named hand-off carries its claim clock; that clock, not the Editing
    // column, says the job is out (lib/posts/editor-hold.ts, 2026-10-13).
    editClaimDueAt: new Date("2099-01-01T00:00:00Z"),
    editorState: "NOT_STARTED",
    editStartedAt: null,
    editDoneAt: null,
    editedByUserId: null,
    editNetMs: 0,
    editBreakCount: 0,
    editRevisionCount: 0,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(FIXED);
  mockRequireEditor.mockResolvedValue(editorOk);
  mockPrisma.scheduledPost.findUnique.mockResolvedValue(post());
  mockPrisma.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  mockPrisma.editBreak.findFirst.mockResolvedValue(null);
  mockPrisma.editBreak.findMany.mockResolvedValue([]);
  mockPrisma.editBreak.create.mockResolvedValue({ id: "brk-1" });
  mockPrisma.editBreak.updateMany.mockResolvedValue({ count: 0 });
  mockPrisma.postEditDelivery.findFirst.mockResolvedValue(null);
  mockPrisma.postEditDelivery.aggregate.mockResolvedValue({ _max: { sortOrder: null } });
  mockPrisma.$transaction.mockImplementation(
    async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma),
  );
});

afterEach(() => {
  vi.useRealTimers();
});

/** Assert NOTHING at all was written to either table (nor a tx opened). */
function assertNoWrites() {
  expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  expect(mockPrisma.editBreak.create).not.toHaveBeenCalled();
  expect(mockPrisma.editBreak.updateMany).not.toHaveBeenCalled();
  expect(mockPrisma.$transaction).not.toHaveBeenCalled();
}

describe("IDOR — an editor not assigned to the creator can never mutate (403, no write)", () => {
  for (const action of ["PAUSE", "RESUME", "FINISH"] as const) {
    it(`${action} on an UNASSIGNED creator's post → 403 and NO write of any kind`, async () => {
      mockPrisma.scheduledPost.findUnique.mockResolvedValue(
        // creator-x is NOT in creatorUserIds, and the row is otherwise in a
        // state that WOULD permit the action if the guard were missing.
        post({ userId: "creator-x", editorState: "IN_PROGRESS" }),
      );
      const res = await PATCH(req({ action }), params);
      expect(res.status).toBe(403);
      // The IDOR guard sits BEFORE any break read — even findFirst never runs.
      expect(mockPrisma.editBreak.findFirst).not.toHaveBeenCalled();
      expect(mockPrisma.editBreak.findMany).not.toHaveBeenCalled();
      assertNoWrites();
    });
  }

  it("cross-org creator (in NEITHER assigned nor org) is rejected identically", async () => {
    mockRequireEditor.mockResolvedValue({ ...editorOk, creatorUserIds: [] });
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(
      post({ userId: "creator-a", editorState: "IN_PROGRESS" }),
    );
    const res = await PATCH(req({ action: "PAUSE" }), params);
    expect(res.status).toBe(403);
    assertNoWrites();
  });
});

describe("PAUSE — durable break row, exact timestamps, no state-machine touch", () => {
  it("PAUSE without START (NOT_STARTED) → 409 and opens NO break", async () => {
    const res = await PATCH(req({ action: "PAUSE" }), params); // default NOT_STARTED
    expect(res.status).toBe(409);
    expect(mockPrisma.editBreak.create).not.toHaveBeenCalled();
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("PAUSE on IN_PROGRESS writes startedAt === now, the editor, and the revision snapshot; never changes editorState", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(
      post({ editorState: "IN_PROGRESS", editRevisionCount: 3 }),
    );
    const res = await PATCH(req({ action: "PAUSE" }), params);
    expect(res.status).toBe(200);
    const data = mockPrisma.editBreak.create.mock.calls[0]![0].data;
    expect(data.scheduledPostId).toBe("post-1");
    expect(data.editorUserId).toBe("editor-1");
    expect(data.editRevisionCount).toBe(3);
    // EXACT: with frozen time the break stamps `now` precisely.
    expect(data.startedAt.getTime()).toBe(FIXED.getTime());
    // endedAt must be absent/open on a fresh break.
    expect(data.endedAt).toBeUndefined();
    // A pause is additive-only — the footage/editor state machine is untouched.
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("open-break uniqueness: a concurrent PAUSE that trips the partial-unique index (P2002) is swallowed → 200, no throw", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(
      post({ editorState: "IN_PROGRESS" }),
    );
    const { Prisma } = await import("@prisma/client");
    mockPrisma.editBreak.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("duplicate open break", {
        code: "P2002",
        clientVersion: "6",
      }),
    );
    const res = await PATCH(req({ action: "PAUSE" }), params);
    expect(res.status).toBe(200);
  });

  it("a NON-P2002 create error is NOT swallowed (propagates)", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(
      post({ editorState: "IN_PROGRESS" }),
    );
    const { Prisma } = await import("@prisma/client");
    mockPrisma.editBreak.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("fk violation", {
        code: "P2003",
        clientVersion: "6",
      }),
    );
    await expect(PATCH(req({ action: "PAUSE" }), params)).rejects.toBeTruthy();
  });
});

describe("RESUME — closes EXACTLY the open break", () => {
  it("closes the open break scoped to endedAt=null, stamps endedAt === now, opens nothing, no scheduledPost write", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(
      post({ editorState: "IN_PROGRESS" }),
    );
    mockPrisma.editBreak.findFirst.mockResolvedValue({
      id: "brk-open",
      startedAt: new Date(FIXED.getTime() - 10 * MIN),
    });
    mockPrisma.editBreak.updateMany.mockResolvedValue({ count: 1 });
    const res = await PATCH(req({ action: "RESUME" }), params);
    expect(res.status).toBe(200);
    const call = mockPrisma.editBreak.updateMany.mock.calls[0]![0];
    // Scoped to the ONE open break — a closed prior break can never be reopened
    // or double-touched.
    expect(call.where).toEqual({ scheduledPostId: "post-1", endedAt: null });
    expect(call.data.endedAt.getTime()).toBe(FIXED.getTime());
    expect(mockPrisma.editBreak.create).not.toHaveBeenCalled();
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("RESUME with no open break is an idempotent no-op → 200, no close", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(
      post({ editorState: "IN_PROGRESS" }),
    );
    const res = await PATCH(req({ action: "RESUME" }), params);
    expect(res.status).toBe(200);
    expect(mockPrisma.editBreak.updateMany).not.toHaveBeenCalled();
  });
});

describe("FINISH — EXACT net = (finish − start) − Σ breaks, open break at finish counted", () => {
  function finishRow(over: Record<string, unknown>) {
    // All three findUnique reads (load, tx re-read, respondReload) see the same
    // IN_PROGRESS row so the tx guard passes and we can assert on the write.
    const row = post({ editorState: "IN_PROGRESS", ...over });
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(row);
    return row;
  }

  it("an OPEN break at finish becomes [start,now] and is netted out — EXACT ms", async () => {
    const start = new Date(FIXED.getTime() - 60 * MIN); // 60m gross
    finishRow({ editStartedAt: start, editNetMs: 0, editBreakCount: 0 });
    // The route closes the open break (endedAt=now) then re-reads the closed set.
    // Simulate exactly that: one break [now−20m, now] = 20m paused.
    mockPrisma.editBreak.findMany.mockResolvedValue([
      { startedAt: new Date(FIXED.getTime() - 20 * MIN), endedAt: FIXED },
    ]);
    const res = await PATCH(req({ action: "FINISH" }), params);
    expect(res.status).toBe(200);
    const data = mockPrisma.scheduledPost.updateMany.mock.calls[0]![0].data;
    // net = 60m gross − 20m break = 40m, EXACT.
    expect(data.editNetMs).toBe(40 * MIN);
    expect(data.editBreakCount).toBe(1);
    expect(data.editorState).toBe("DONE");
    expect(data.creativePhase).toBe("FEEDBACK");
    // The route must have closed any open break BEFORE summing.
    expect(mockPrisma.editBreak.updateMany).toHaveBeenCalledWith({
      where: { scheduledPostId: "post-1", endedAt: null },
      data: { endedAt: expect.any(Date) },
    });
  });

  it("revision cycle ACCUMULATES: prior net + this round's net (EXACT), break counts add", async () => {
    const start = new Date(FIXED.getTime() - 15 * MIN); // this round gross 15m, no breaks
    finishRow({ editStartedAt: start, editNetMs: 30 * MIN, editBreakCount: 2 });
    mockPrisma.editBreak.findMany.mockResolvedValue([]); // no breaks this round
    const res = await PATCH(req({ action: "FINISH" }), params);
    expect(res.status).toBe(200);
    const data = mockPrisma.scheduledPost.updateMany.mock.calls[0]![0].data;
    // 30m prior + 15m this round = 45m; break count unchanged at 2.
    expect(data.editNetMs).toBe(45 * MIN);
    expect(data.editBreakCount).toBe(2);
  });

  it("overlapping in-session breaks summing past gross clamp this round's net to 0 (never negative), prior net preserved", async () => {
    const start = new Date(FIXED.getTime() - 60 * MIN); // 60m gross
    finishRow({ editStartedAt: start, editNetMs: 100_000, editBreakCount: 1 });
    // Two 40m breaks, both STARTED within the session (>= start) but overlapping
    // → Σ = 80m > 60m gross (a data anomaly). Net must clamp to 0, not go negative.
    mockPrisma.editBreak.findMany.mockResolvedValue([
      { startedAt: new Date(FIXED.getTime() - 50 * MIN), endedAt: new Date(FIXED.getTime() - 10 * MIN) },
      { startedAt: new Date(FIXED.getTime() - 45 * MIN), endedAt: new Date(FIXED.getTime() - 5 * MIN) },
    ]);
    const res = await PATCH(req({ action: "FINISH" }), params);
    expect(res.status).toBe(200);
    const data = mockPrisma.scheduledPost.updateMany.mock.calls[0]![0].data;
    // this round net clamps to 0 → total stays at the prior 100_000; count +2.
    expect(data.editNetMs).toBe(100_000);
    expect(data.editBreakCount).toBe(3);
  });

  it("Finish-before-Start (NOT_STARTED) → 409, no write, no tx", async () => {
    const res = await PATCH(req({ action: "FINISH" }), params); // default NOT_STARTED
    expect(res.status).toBe(409);
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });
});

describe("S12 — session ownership: one editor can't drive another's live session", () => {
  // The acting editor is editorOk.userId = "editor-1". "editor-A" owns the
  // session (both share creator-a, so the IDOR/creator-scope guard PASSES — the
  // ONLY thing that stops editor-1 is the new session-ownership check on the
  // LOCK-HELD editedByUserId).
  function ownedByOther(over: Record<string, unknown> = {}) {
    return post({
      editorState: "IN_PROGRESS",
      editedByUserId: "editor-A",
      ...over,
    });
  }

  it("FINISH on another editor's IN_PROGRESS session → 403, NO state flip, NO break close", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(
      ownedByOther({ editStartedAt: new Date(FIXED.getTime() - 30 * MIN) }),
    );
    const res = await PATCH(req({ action: "FINISH" }), params);

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Another editor owns this session" });
    // The session owner's state is untouched: no DONE flip, no break-close write.
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.editBreak.updateMany).not.toHaveBeenCalled();
    // The check happened UNDER the lock (inside the tx), so it can't race.
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mockPrisma.$queryRaw).toHaveBeenCalled();
  });

  it("PAUSE on another editor's session → 403, opens NO break", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(ownedByOther());
    const res = await PATCH(req({ action: "PAUSE" }), params);

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Another editor owns this session" });
    expect(mockPrisma.editBreak.create).not.toHaveBeenCalled();
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("RESUME on another editor's session → 403, closes NOTHING (their open break survives)", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(ownedByOther());
    // The owner has an open break; the interloper must NOT be able to close it.
    mockPrisma.editBreak.findFirst.mockResolvedValue({
      id: "brk-owner",
      startedAt: new Date(FIXED.getTime() - 10 * MIN),
    });
    const res = await PATCH(req({ action: "RESUME" }), params);

    expect(res.status).toBe(403);
    expect(mockPrisma.editBreak.updateMany).not.toHaveBeenCalled();
  });

  it("POSITIVE CONTROL: the OWNER (editedByUserId === acting) finishes their OWN session normally", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(
      post({
        editorState: "IN_PROGRESS",
        editedByUserId: "editor-1", // the acting editor OWNS it
        editStartedAt: new Date(FIXED.getTime() - 20 * MIN),
        editNetMs: 0,
        editBreakCount: 0,
      }),
    );
    mockPrisma.editBreak.findMany.mockResolvedValue([]);
    const res = await PATCH(req({ action: "FINISH" }), params);

    expect(res.status).toBe(200);
    const data = mockPrisma.scheduledPost.updateMany.mock.calls[0]![0].data;
    expect(data.editorState).toBe("DONE");
    expect(data.creativePhase).toBe("FEEDBACK");
    expect(data.editNetMs).toBe(20 * MIN); // 20m gross, no breaks
  });

  it("a null-owner IN_PROGRESS row (unowned / legacy) is NOT blocked — the state machine still governs it", async () => {
    // editedByUserId null means "unowned": the ownership gate must not fire (it
    // would wedge legacy rows). PAUSE proceeds and opens a break for the actor.
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(
      post({ editorState: "IN_PROGRESS", editedByUserId: null }),
    );
    const res = await PATCH(req({ action: "PAUSE" }), params);
    expect(res.status).toBe(200);
    expect(mockPrisma.editBreak.create).toHaveBeenCalled();
  });
});

describe("F1 — locked-post serialization (post-#714 audit)", () => {
  it("PAUSE loses the race to a concurrent FINISH: the LOCKED re-read sees DONE → 409, NO break row created", async () => {
    // The initial (pre-lock) load still shows IN_PROGRESS — the stale view a
    // PAUSE would have trusted before F1. But a concurrent FINISH committed
    // DONE/FEEDBACK first; the SELECT … FOR UPDATE re-read inside the tx sees
    // that authoritative state, so PAUSE must refuse and open NOTHING.
    mockPrisma.scheduledPost.findUnique
      .mockResolvedValueOnce(post({ editorState: "IN_PROGRESS" })) // outer load (stale)
      .mockResolvedValueOnce(
        post({ editorState: "DONE", creativePhase: "FEEDBACK" }), // LOCKED re-read (authoritative)
      );

    const res = await PATCH(req({ action: "PAUSE" }), params);

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "Only a video you're actively editing can be paused.",
    });
    // The whole point: NO durable break row was opened on a finished post.
    expect(mockPrisma.editBreak.create).not.toHaveBeenCalled();
    // The lock WAS taken inside a transaction (that is what saw the DONE state).
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mockPrisma.$queryRaw).toHaveBeenCalled();
  });

  it("RESUME closes its break UNDER the post lock — the FOR UPDATE lock is acquired BEFORE the close write", async () => {
    // A FINISH summarizing breaks takes the SAME row lock, so it can never
    // interleave with this close: the closed break is seen exactly once and no
    // orphan open break survives on the finished row. We pin the invariant that
    // makes that true: the lock precedes the close in the SAME transaction.
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(
      post({ editorState: "IN_PROGRESS" }),
    );
    mockPrisma.editBreak.findFirst.mockResolvedValue({
      id: "brk-open",
      startedAt: new Date(FIXED.getTime() - 10 * MIN),
    });
    mockPrisma.editBreak.updateMany.mockResolvedValue({ count: 1 });

    const res = await PATCH(req({ action: "RESUME" }), params);
    expect(res.status).toBe(200);

    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    // Lock BEFORE the close — the serialization guarantee, in call order.
    const lockOrder = mockPrisma.$queryRaw.mock.invocationCallOrder[0]!;
    const closeOrder = mockPrisma.editBreak.updateMany.mock.invocationCallOrder[0]!;
    expect(lockOrder).toBeLessThan(closeOrder);
    // And the close is still scoped to the ONE open break.
    expect(mockPrisma.editBreak.updateMany.mock.calls[0]![0].where).toEqual({
      scheduledPostId: "post-1",
      endedAt: null,
    });
  });
});
