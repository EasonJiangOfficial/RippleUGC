/**
 * Integration tests for PATCH /api/editor/videos/[id] — the editor
 * Start / Pause / Resume / Finish workflow route.
 *
 * Only `@/lib/editor/auth` (the guard) and `@/lib/prisma` (the data boundary)
 * are mocked; the REAL `planEditorTransition` + `planBreakTransition` state
 * machines run over the mocked rows so the route's guards + writes are exercised
 * end-to-end. `$transaction` runs its callback against the same mocked client.
 *
 * Pinned:
 *  - AUTH: the guard's error response passes straight through (no DB read).
 *  - IDOR / assignment-scope (critical, negative): any action on a post whose
 *    creator is NOT in the editor's assigned set → 403 and NO write.
 *  - State machine: START stamps IN_PROGRESS + editStartedAt + editedByUserId;
 *    FINISH stamps DONE + editDoneAt AND flips creativePhase → FEEDBACK;
 *    Finish-before-Start → 409 no write; double-Start / double-Finish → 200 no
 *    write.
 *  - PAUSE/RESUME (req D): PAUSE opens an EditBreak only for an IN_PROGRESS row;
 *    RESUME closes the open break; both are idempotent on repeat; PAUSE on a
 *    NOT_STARTED / DONE row → 409 and NO break write; the row NEVER changes
 *    editorState (a paused post stays IN_PROGRESS).
 *  - CONCURRENCY: the FINISH write is a COMPARE-AND-SET (`updateMany` guarded on
 *    the exact planned-from editorState + creativePhase). A stale/concurrent
 *    FINISH whose guard matches 0 rows must NOT double-write.
 *  - MONEY-FREE: the success payload carries no earnings key.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireEditor = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/auth", () => ({
  requireEditor: () => mockRequireEditor(),
}));

const mockPrisma = vi.hoisted(() => ({
  scheduledPost: { findUnique: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
  editRequest: { findMany: vi.fn() },
  editTask: { findMany: vi.fn() },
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
  // F1: PAUSE/RESUME/FINISH now take a SELECT … FOR UPDATE lock on the post row
  // (lockEditPostRow) inside the transaction before touching any break/state.
  $queryRaw: vi.fn(),
  $transaction: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { PATCH } from "@/app/api/editor/videos/[id]/route";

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
  mockRequireEditor.mockResolvedValue(editorOk);
  // Default: every findUnique (initial load, tx re-read, respondReload) returns
  // the same row; tests that care override with mockResolvedValueOnce.
  mockPrisma.scheduledPost.findUnique.mockResolvedValue(post());
  mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
  mockPrisma.editRequest.findMany.mockResolvedValue([]);
  mockPrisma.editTask.findMany.mockResolvedValue([]);
  // Default: the compare-and-set matched exactly one row (we won the write).
  mockPrisma.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  // EditBreak defaults: no open break, no closed breaks this session.
  mockPrisma.editBreak.findFirst.mockResolvedValue(null);
  mockPrisma.editBreak.findMany.mockResolvedValue([]);
  mockPrisma.editBreak.create.mockResolvedValue({ id: "brk-1" });
  mockPrisma.editBreak.updateMany.mockResolvedValue({ count: 0 });
  // File-less FINISH now looks for a confirmed tray cut before staying Drive.
  mockPrisma.postEditDelivery.findFirst.mockResolvedValue(null);
  mockPrisma.postEditDelivery.aggregate.mockResolvedValue({ _max: { sortOrder: null } });
  // $transaction runs the callback against the same mocked client.
  mockPrisma.$transaction.mockImplementation(
    async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma),
  );
});

describe("auth", () => {
  it("passes the guard error through and never reads the DB", async () => {
    const unauth = NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    mockRequireEditor.mockResolvedValue({
      userId: null,
      brandId: null,
      creatorUserIds: null,
      error: unauth,
    });
    const res = await PATCH(req({ action: "START" }), params);
    expect(res).toBe(unauth);
    expect(mockPrisma.scheduledPost.findUnique).not.toHaveBeenCalled();
  });

  it("rejects an unknown action with 400", async () => {
    const res = await PATCH(req({ action: "DELETE" }), params);
    expect(res.status).toBe(400);
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("404s when the post does not exist", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(null);
    const res = await PATCH(req({ action: "START" }), params);
    expect(res.status).toBe(404);
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });
});

describe("publishing transport ownership", () => {
  it.each(["SWELLO", "UNKNOWN", undefined])("refuses Start for transport %s without state writes", async (publishTransport) => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(post({ publishTransport }));
    const res = await PATCH(req({ action: "START" }), params);
    expect(res.status).toBe(409);
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });
});

describe("transport changed after initial read", () => {
  it("Finish refuses under Post lock before closing breaks or attaching a cut", async () => {
    const active = post({ editorState: "IN_PROGRESS", editedByUserId: "editor-1", editStartedAt: new Date() });
    mockPrisma.scheduledPost.findUnique.mockResolvedValueOnce(active).mockResolvedValue({ ...active, publishTransport: "SWELLO" });
    const res = await PATCH(req({ action: "FINISH" }), params);
    expect(res.status).toBe(409);
    expect(mockPrisma.editBreak.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.postEditDelivery.create).not.toHaveBeenCalled();
  });
  it("Start's atomic claim requires stored null and reports a lost claim", async () => {
    mockPrisma.scheduledPost.updateMany.mockResolvedValue({ count: 0 });
    expect((await PATCH(req({ action: "START" }), params)).status).toBe(409);
    expect(mockPrisma.scheduledPost.updateMany.mock.calls[0][0].where.publishTransport).toBeNull();
  });
});

describe("assignment-scope security (negative)", () => {
  it("403s Start on a post whose creator is NOT assigned, and does NOT write", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(
      post({ userId: "creator-x" }), // not in creatorUserIds
    );
    const res = await PATCH(req({ action: "START" }), params);
    expect(res.status).toBe(403);
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("403s Pause on a post whose creator is NOT assigned, and opens NO break", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(
      post({ userId: "creator-x", editorState: "IN_PROGRESS" }),
    );
    const res = await PATCH(req({ action: "PAUSE" }), params);
    expect(res.status).toBe(403);
    expect(mockPrisma.editBreak.create).not.toHaveBeenCalled();
  });

  it("403s Finish on a post whose creator is NOT assigned, and does NOT write", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(
      post({ userId: "creator-x", editorState: "IN_PROGRESS" }),
    );
    const res = await PATCH(req({ action: "FINISH" }), params);
    expect(res.status).toBe(403);
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });
});

describe("START", () => {
  it("refuses a seventh named job while the editor holds six marketplace claims", async () => {
    mockPrisma.editRequest.findMany.mockResolvedValue(Array.from({ length: 6 }, (_, i) => ({ id: `active_request_${i}`, scheduledPostId: null })));
    const res = await PATCH(req({ action: "START" }), params);
    expect(res.status).toBe(429);
    expect((await res.json()).error).toMatch(/6 jobs at a time.*Finish an active job/i);
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("starts a sixth named job while the editor holds five marketplace claims", async () => {
    mockPrisma.editRequest.findMany.mockResolvedValue(Array.from({ length: 5 }, (_, i) => ({ id: `active_request_${i}`, scheduledPostId: null })));
    const res = await PATCH(req({ action: "START" }), params);
    expect(res.status).toBe(200);
    expect(mockPrisma.scheduledPost.updateMany).toHaveBeenCalledOnce();
  });

  it("starts a named handoff for the same post as its active marketplace claim", async () => {
    mockPrisma.editRequest.findMany.mockResolvedValue([{ id: "active_request", scheduledPostId: "post-1" }]);
    const res = await PATCH(req({ action: "START" }), params);
    expect(res.status).toBe(200);
    expect(mockPrisma.scheduledPost.updateMany).toHaveBeenCalledOnce();
  });

  it("stamps IN_PROGRESS + editStartedAt + editedByUserId (= the editor), guarded on NOT_STARTED", async () => {
    const res = await PATCH(req({ action: "START" }), params);
    expect(res.status).toBe(200);
    const call = mockPrisma.scheduledPost.updateMany.mock.calls[0]![0];
    expect(call.data.editorState).toBe("IN_PROGRESS");
    expect(call.data.editStartedAt).toBeInstanceOf(Date);
    expect(call.data.editedByUserId).toBe("editor-1");
    expect(call.data.creativePhase).toBeUndefined(); // Start does NOT move phase
    // Compare-and-set guard: only writes if still in the planned-from state.
    expect(call.where.id).toBe("post-1");
    expect(call.where.editorState).toBe("NOT_STARTED");
    expect(call.where.creativePhase).toBe("EDITING");
  });

  it("double-Start (already IN_PROGRESS) → 200 with NO write", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(
      post({ editorState: "IN_PROGRESS" }),
    );
    const res = await PATCH(req({ action: "START" }), params);
    expect(res.status).toBe(200);
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });
});

describe("PAUSE / RESUME (req D)", () => {
  it("PAUSE on an IN_PROGRESS row opens a break for THIS editor + revision round, no state change", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(
      post({ editorState: "IN_PROGRESS", editRevisionCount: 2 }),
    );
    const res = await PATCH(req({ action: "PAUSE" }), params);
    expect(res.status).toBe(200);
    const call = mockPrisma.editBreak.create.mock.calls[0]![0];
    expect(call.data.scheduledPostId).toBe("post-1");
    expect(call.data.editorUserId).toBe("editor-1");
    expect(call.data.editRevisionCount).toBe(2);
    expect(call.data.startedAt).toBeInstanceOf(Date);
    // A pause NEVER changes editorState (no footage-state-machine touch).
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("PAUSE on a NOT_STARTED row → 409 and opens NO break", async () => {
    const res = await PATCH(req({ action: "PAUSE" }), params); // default NOT_STARTED
    expect(res.status).toBe(409);
    expect(mockPrisma.editBreak.create).not.toHaveBeenCalled();
  });

  it("PAUSE on a DONE row → 409 and opens NO break", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(
      post({ editorState: "DONE", creativePhase: "FEEDBACK" }),
    );
    const res = await PATCH(req({ action: "PAUSE" }), params);
    expect(res.status).toBe(409);
    expect(mockPrisma.editBreak.create).not.toHaveBeenCalled();
  });

  it("double-PAUSE (already paused) is an idempotent no-op → 200, no second break", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(
      post({ editorState: "IN_PROGRESS" }),
    );
    mockPrisma.editBreak.findFirst.mockResolvedValue({
      id: "brk-open",
      startedAt: new Date("2026-07-06T10:00:00.000Z"),
    }); // already open
    const res = await PATCH(req({ action: "PAUSE" }), params);
    expect(res.status).toBe(200);
    expect(mockPrisma.editBreak.create).not.toHaveBeenCalled();
  });

  it("a concurrent PAUSE that hits the partial-unique index (P2002) is swallowed as already-paused", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(
      post({ editorState: "IN_PROGRESS" }),
    );
    const { Prisma } = await import("@prisma/client");
    mockPrisma.editBreak.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("dup", {
        code: "P2002",
        clientVersion: "6",
      }),
    );
    const res = await PATCH(req({ action: "PAUSE" }), params);
    expect(res.status).toBe(200); // race → treated as already paused
  });

  it("RESUME with an open break closes it (endedAt set), no state change", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(
      post({ editorState: "IN_PROGRESS" }),
    );
    mockPrisma.editBreak.findFirst.mockResolvedValue({
      id: "brk-open",
      startedAt: new Date("2026-07-06T10:00:00.000Z"),
    });
    mockPrisma.editBreak.updateMany.mockResolvedValue({ count: 1 });
    const res = await PATCH(req({ action: "RESUME" }), params);
    expect(res.status).toBe(200);
    const call = mockPrisma.editBreak.updateMany.mock.calls[0]![0];
    expect(call.where.scheduledPostId).toBe("post-1");
    expect(call.where.endedAt).toBeNull();
    expect(call.data.endedAt).toBeInstanceOf(Date);
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("RESUME with NO open break is an idempotent no-op → 200, no write", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(
      post({ editorState: "IN_PROGRESS" }),
    );
    // findFirst default null → not paused.
    const res = await PATCH(req({ action: "RESUME" }), params);
    expect(res.status).toBe(200);
    expect(mockPrisma.editBreak.updateMany).not.toHaveBeenCalled();
  });

  it("the response surfaces the currently-open break so the client can render Resume", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(
      post({ editorState: "IN_PROGRESS" }),
    );
    // On respondReload, an open break exists.
    const started = new Date("2026-07-06T10:00:00.000Z");
    mockPrisma.editBreak.findFirst
      .mockResolvedValueOnce(null) // the PAUSE existence check
      .mockResolvedValueOnce({ id: "brk-9", startedAt: started }); // respondReload
    const res = await PATCH(req({ action: "PAUSE" }), params);
    const body = await res.json();
    expect(body.openBreak).toEqual({
      id: "brk-9",
      startedAt: started.toISOString(),
    });
  });
});

describe("FINISH", () => {
  it("from IN_PROGRESS → DONE, stamps editDoneAt AND flips phase to FEEDBACK, guarded on IN_PROGRESS", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(
      post({ editorState: "IN_PROGRESS" }),
    );
    const res = await PATCH(req({ action: "FINISH" }), params);
    expect(res.status).toBe(200);
    const call = mockPrisma.scheduledPost.updateMany.mock.calls[0]![0];
    expect(call.data.editorState).toBe("DONE");
    expect(call.data.editDoneAt).toBeInstanceOf(Date);
    expect(call.data.creativePhase).toBe("FEEDBACK");
    // Compare-and-set guard prevents a concurrent FINISH from also writing.
    expect(call.where.editorState).toBe("IN_PROGRESS");
    expect(call.where.creativePhase).toBe("EDITING");
    // FINISH first closes any OPEN break so the paused interval counts.
    expect(mockPrisma.editBreak.updateMany).toHaveBeenCalledWith({
      where: { scheduledPostId: "post-1", endedAt: null },
      data: { endedAt: expect.any(Date) },
    });
  });

  it("accumulates this session's NET time (gross − closed breaks) onto editNetMs", async () => {
    const start = new Date("2026-07-06T11:00:00.000Z");
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(
      post({ editorState: "IN_PROGRESS", editStartedAt: start, editNetMs: 60_000, editBreakCount: 1 }),
    );
    // One 5-minute closed break this session.
    mockPrisma.editBreak.findMany.mockResolvedValue([
      { startedAt: start, endedAt: new Date(start.getTime() + 5 * 60_000) },
    ]);
    const res = await PATCH(req({ action: "FINISH" }), params);
    expect(res.status).toBe(200);
    const call = mockPrisma.scheduledPost.updateMany.mock.calls[0]![0];
    // net this round = (now − start) − 5m breaks, + 60_000 prior. It is strictly
    // greater than the prior 60_000 and the break count grew by exactly 1.
    expect(call.data.editNetMs).toBeGreaterThan(60_000);
    expect(call.data.editBreakCount).toBe(2);
  });

  it("concurrent/stale FINISH: compare-and-set matches 0 rows → 200, NO double-write, returns the already-DONE state", async () => {
    const already = new Date("2026-07-03T02:00:00Z");
    // #1 load IN_PROGRESS, #2 tx re-read still IN_PROGRESS (race not yet
    // committed), #3 respondReload sees the committed DONE state.
    mockPrisma.scheduledPost.findUnique
      .mockResolvedValueOnce(post({ editorState: "IN_PROGRESS" }))
      .mockResolvedValueOnce(post({ editorState: "IN_PROGRESS" }))
      .mockResolvedValueOnce(
        post({ editorState: "DONE", creativePhase: "FEEDBACK", editDoneAt: already }),
      );
    mockPrisma.scheduledPost.updateMany.mockResolvedValue({ count: 0 });

    const res = await PATCH(req({ action: "FINISH" }), params);
    expect(res.status).toBe(200);
    // It DID attempt the guarded write (so the winner still commits exactly once)...
    const call = mockPrisma.scheduledPost.updateMany.mock.calls[0]![0];
    expect(call.where.editorState).toBe("IN_PROGRESS");
    // ...but returns the authoritative re-read, not a second editDoneAt stamp.
    const body = await res.json();
    expect(body.editorState).toBe("DONE");
    expect(body.editDoneAt).toBe(already.toISOString());
  });

  it("tx re-read already DONE (lost the race before write) → NO scheduledPost write", async () => {
    mockPrisma.scheduledPost.findUnique
      .mockResolvedValueOnce(post({ editorState: "IN_PROGRESS" })) // load
      .mockResolvedValueOnce(post({ editorState: "DONE", creativePhase: "FEEDBACK" })) // tx re-read
      .mockResolvedValueOnce(post({ editorState: "DONE", creativePhase: "FEEDBACK" })); // respondReload
    const res = await PATCH(req({ action: "FINISH" }), params);
    expect(res.status).toBe(200);
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("Finish before Start (NOT_STARTED) → 409 and NO write", async () => {
    const res = await PATCH(req({ action: "FINISH" }), params);
    expect(res.status).toBe(409);
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("double-Finish (already DONE) → 200 with NO write", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(
      post({ editorState: "DONE", creativePhase: "FEEDBACK" }),
    );
    const res = await PATCH(req({ action: "FINISH" }), params);
    expect(res.status).toBe(200);
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });
});

describe("money-free", () => {
  it("the success payload carries no earnings key", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(
      post({ editorState: "IN_PROGRESS" }),
    );
    const res = await PATCH(req({ action: "FINISH" }), params);
    const body = await res.json();
    const keys = Object.keys(body).join(" ").toLowerCase();
    expect(keys).not.toMatch(/pay|earn|payout|amount|money|price|revenue/);
  });
});

describe("editor work after a creator moves the board card", () => {
  it("starts the real named job in another column and rechecks the hold in its write", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(post({ creativePhase: "FILMING", editClaimDueAt: new Date(), plannedEditRequests: [] }));
    const res = await PATCH(req({ action: "START" }), params);
    expect(res.status).toBe(200);
    const write = mockPrisma.scheduledPost.updateMany.mock.calls[0][0];
    expect(write.data.editorState).toBe("IN_PROGRESS");
    expect(write.data.creativePhase).toBeUndefined();
    expect(write.where.AND).toEqual([{
      OR: [
        { editClaimDueAt: { not: null } },
        { editDeliveryDueAt: { not: null } },
      ],
    }]);
  });

  it("cannot start a cancelled pool job merely because its card remains Editing", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(post({ editClaimDueAt: null, plannedEditRequests: [{ status: "CANCELLED" }] }));
    const res = await PATCH(req({ action: "START" }), params);
    expect(res.status).toBe(409);
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });
});
