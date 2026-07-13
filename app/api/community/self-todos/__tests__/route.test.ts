/**
 * Route-level tests for the self-todo API — exercises the REAL POST/GET/PATCH/
 * DELETE handlers (validation, session gate, ownership wiring) against a mocked
 * session + service. Mirrors the hoisted-mock pattern in roadmap-day-range-routes.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { NextResponse } from "next/server";

const { requireSessionMock, svc } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  svc: {
    getSelfTodosForCreator: vi.fn(),
    createSelfTodo: vi.fn(),
    updateSelfTodo: vi.fn(),
    setSelfTodoCompletion: vi.fn(),
    deleteSelfTodo: vi.fn(),
  },
}));

vi.mock("@/lib/session", () => ({ requireSession: requireSessionMock }));
vi.mock("@/lib/community/self-todos", () => svc);

import { GET, POST } from "@/app/api/community/self-todos/route";
import { PATCH, DELETE } from "@/app/api/community/self-todos/[id]/route";

const OK_SESSION = { userId: "me", error: undefined };
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const post = (body: unknown) =>
  new NextRequest("http://localhost/api/community/self-todos", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
// POST takes no ctx (no dynamic segment), but the withJsonErrorBoundary
// wrapper's TYPE always requires (req, ctx) — pass a throwaway ctx so call
// sites still type-check.
const callPost = (body: unknown) => POST(post(body), undefined);
const patch = (body: unknown) =>
  new NextRequest("http://localhost/api/community/self-todos/t1", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue(OK_SESSION);
});

describe("GET /api/community/self-todos", () => {
  it("returns the session creator's own to-dos", async () => {
    svc.getSelfTodosForCreator.mockResolvedValue([{ id: "a" }]);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ todos: [{ id: "a" }] });
    expect(svc.getSelfTodosForCreator).toHaveBeenCalledWith("me");
  });

  it("returns the auth error when there is no session", async () => {
    requireSessionMock.mockResolvedValue({
      userId: undefined,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await GET();
    expect(res.status).toBe(401);
    expect(svc.getSelfTodosForCreator).not.toHaveBeenCalled();
  });
});

describe("POST /api/community/self-todos", () => {
  it("creates a to-do scoped to the session user, trimming description", async () => {
    svc.createSelfTodo.mockResolvedValue({ id: "new" });
    const res = await callPost({ title: "  Do it  ", description: "  note  ", dueDate: "2026-07-01" });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ todo: { id: "new" } });
    expect(svc.createSelfTodo).toHaveBeenCalledWith(
      "me",
      expect.objectContaining({ title: "Do it", description: "note" }),
    );
  });

  it("rejects a blank title (400)", async () => {
    const res = await callPost({ title: "   ", dueDate: "2026-07-01" });
    expect(res.status).toBe(400);
    expect(svc.createSelfTodo).not.toHaveBeenCalled();
  });

  it("rejects a missing/blank dueDate (400 — not a 1970 epoch)", async () => {
    const res = await callPost({ title: "x", dueDate: "" });
    expect(res.status).toBe(400);
    const res2 = await callPost({ title: "x", dueDate: null });
    expect(res2.status).toBe(400);
    expect(svc.createSelfTodo).not.toHaveBeenCalled();
  });

  it("rejects startDate after dueDate (400)", async () => {
    const res = await callPost({ title: "x", startDate: "2026-07-10", dueDate: "2026-07-01" });
    expect(res.status).toBe(400);
    expect(svc.createSelfTodo).not.toHaveBeenCalled();
  });

  it("passes a null description through when omitted", async () => {
    svc.createSelfTodo.mockResolvedValue({ id: "n" });
    await callPost({ title: "x", dueDate: "2026-07-01" });
    expect(svc.createSelfTodo).toHaveBeenCalledWith(
      "me",
      expect.objectContaining({ description: null }),
    );
  });

  it("gates on the session (returns auth error, no create)", async () => {
    requireSessionMock.mockResolvedValue({
      userId: undefined,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await callPost({ title: "x", dueDate: "2026-07-01" });
    expect(res.status).toBe(401);
    expect(svc.createSelfTodo).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/community/self-todos/[id]", () => {
  it("toggles completion scoped to the session user", async () => {
    svc.setSelfTodoCompletion.mockResolvedValue(true);
    const res = await PATCH(patch({ completed: true }), params("t1"));
    expect(res.status).toBe(200);
    expect(svc.setSelfTodoCompletion).toHaveBeenCalledWith("t1", "me", true);
    expect(svc.updateSelfTodo).not.toHaveBeenCalled();
  });

  it("edits fields, passing undefined (leave) vs null (clear) faithfully", async () => {
    svc.updateSelfTodo.mockResolvedValue(true);
    // startDate explicitly null → clear; description omitted → undefined (leave)
    await PATCH(patch({ title: "Renamed", startDate: null }), params("t1"));
    expect(svc.updateSelfTodo).toHaveBeenCalledWith(
      "t1",
      "me",
      expect.objectContaining({ title: "Renamed", description: undefined, startDate: null }),
    );
  });

  it("rejects an empty patch (400)", async () => {
    const res = await PATCH(patch({}), params("t1"));
    expect(res.status).toBe(400);
    expect(svc.updateSelfTodo).not.toHaveBeenCalled();
    expect(svc.setSelfTodoCompletion).not.toHaveBeenCalled();
  });

  it("rejects startDate after dueDate when both are in the patch (400)", async () => {
    const res = await PATCH(patch({ startDate: "2026-07-10", dueDate: "2026-07-01" }), params("t1"));
    expect(res.status).toBe(400);
  });

  it("returns 404 when nothing matched (not owned)", async () => {
    svc.setSelfTodoCompletion.mockResolvedValue(false);
    const res = await PATCH(patch({ completed: true }), params("t1"));
    expect(res.status).toBe(404);
  });

  it("maps a DB CHECK violation to a 400", async () => {
    svc.updateSelfTodo.mockRejectedValue(new Error("check constraint"));
    const res = await PATCH(patch({ startDate: "2026-07-01" }), params("t1"));
    expect(res.status).toBe(400);
  });
});

describe("DELETE /api/community/self-todos/[id]", () => {
  it("deletes scoped to the session user", async () => {
    svc.deleteSelfTodo.mockResolvedValue(true);
    const res = await DELETE(new NextRequest("http://localhost/x", { method: "DELETE" }), params("t1"));
    expect(res.status).toBe(200);
    expect(svc.deleteSelfTodo).toHaveBeenCalledWith("t1", "me");
  });

  it("returns 404 when nothing matched (not owned)", async () => {
    svc.deleteSelfTodo.mockResolvedValue(false);
    const res = await DELETE(new NextRequest("http://localhost/x", { method: "DELETE" }), params("t1"));
    expect(res.status).toBe(404);
  });
});
