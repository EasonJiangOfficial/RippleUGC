/**
 * Integration tests for PATCH /api/editor/videos/[id] — the editor Start/Finish
 * workflow route.
 *
 * Only `@/lib/editor/auth` (the guard) and `@/lib/prisma` (the data boundary)
 * are mocked; the REAL `planEditorTransition` state machine runs over the
 * mocked row so the route's guards + writes are exercised end-to-end.
 *
 * Pinned:
 *  - AUTH: the guard's error response passes straight through (no DB read).
 *  - IDOR / assignment-scope (critical, negative): Start/Finish on a post whose
 *    creator is NOT in the editor's assigned set → 403 and NO write.
 *  - State machine: START stamps IN_PROGRESS + editStartedAt + editedByUserId;
 *    FINISH stamps DONE + editDoneAt AND flips creativePhase → FEEDBACK;
 *    Finish-before-Start → 409 no write; double-Start / double-Finish → 200 no
 *    write.
 *  - CONCURRENCY (Codex HIGH): the write is a COMPARE-AND-SET (`updateMany`
 *    guarded on the exact planned-from editorState + creativePhase). A stale /
 *    concurrent FINISH whose guard matches 0 rows must NOT double-write — it
 *    returns the authoritative already-transitioned state.
 *  - MONEY-FREE: the success payload carries no earnings key.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireEditor = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/auth", () => ({
  requireEditor: () => mockRequireEditor(),
}));

const mockPrisma = vi.hoisted(() => ({
  scheduledPost: { findUnique: vi.fn(), updateMany: vi.fn() },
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
    creativePhase: "EDITING",
    editorState: "NOT_STARTED",
    editStartedAt: null,
    editDoneAt: null,
    editedByUserId: null,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireEditor.mockResolvedValue(editorOk);
  // Default: both the planning read and the authoritative re-read return the
  // same row (tests that care about the re-read override with mockResolvedValueOnce).
  mockPrisma.scheduledPost.findUnique.mockResolvedValue(post());
  // Default: the compare-and-set matched exactly one row (we won the write).
  mockPrisma.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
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

describe("assignment-scope security (negative)", () => {
  it("403s Start on a post whose creator is NOT assigned, and does NOT write", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue(
      post({ userId: "creator-x" }), // not in creatorUserIds
    );
    const res = await PATCH(req({ action: "START" }), params);
    expect(res.status).toBe(403);
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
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
  });

  it("concurrent/stale FINISH: compare-and-set matches 0 rows → 200, NO double-write, returns the already-DONE state", async () => {
    // Planning read sees IN_PROGRESS, but another request already moved it to
    // DONE, so the guarded updateMany matches nothing (count 0). editDoneAt must
    // NOT be overwritten — the response reflects the authoritative DONE state.
    const already = new Date("2026-07-03T02:00:00Z");
    mockPrisma.scheduledPost.findUnique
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
