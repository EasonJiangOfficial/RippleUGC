/**
 * Inc 6b — Ultra editor POOL, SUBMIT route auth + org-scope pass-through.
 *
 * FIX 1 (cross-org submit IDOR): the route MUST thread the acting editor's
 * session `brandIds` (from requireEditor) into `submitEditTask` so a multi-seat
 * editor can never submit a task that lives in a DIFFERENT org. This suite
 * mocks the auth chokepoint + the submit lib and asserts the exact 3-arg call
 * (id, userId, brandIds) — a caller can never widen the org scope. `brandIds`
 * is EVERY seat the editor holds, not one: an editor who claimed under their
 * platform seat and later gained a brand seat must still be able to DELIVER
 * that claim. Widening delivery is safe; the exclusivity restriction lives at
 * the CLAIM door only (lib/editor/exclusivity.ts).
 *
 * A should-pass test that fails on the real route is a REAL bug (reported).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const requireEditorMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/auth", () => ({
  requireEditor: () => requireEditorMock(),
}));

const submitEditTaskMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/pool", () => ({
  submitEditTask: (...args: unknown[]) => submitEditTaskMock(...args),
}));

import { POST as submitRoute } from "@/app/api/editor/tasks/[id]/submit/route";

function callRoute(id: string) {
  return submitRoute(
    new NextRequest("http://localhost/api/editor/tasks/x/submit", { method: "POST" }),
    { params: Promise.resolve({ id }) },
  );
}

beforeEach(() => {
  requireEditorMock.mockReset();
  submitEditTaskMock.mockReset();
});

describe("POST /api/editor/tasks/[id]/submit — auth gate + brand pass-through", () => {
  it("anon (401 from requireEditor) → 401 and NEVER submits", async () => {
    requireEditorMock.mockResolvedValue({
      userId: null,
      brandId: null,
      brandIds: null,
      headEditorBrandIds: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await callRoute("task-1");
    expect(res.status).toBe(401);
    expect(submitEditTaskMock).not.toHaveBeenCalled();
  });

  it("authenticated non-editor (403 from requireEditor) → 403 and NEVER submits", async () => {
    requireEditorMock.mockResolvedValue({
      userId: null,
      brandId: null,
      brandIds: null,
      headEditorBrandIds: null,
      error: NextResponse.json({ error: "Editor access required" }, { status: 403 }),
    });

    const res = await callRoute("task-1");
    expect(res.status).toBe(403);
    expect(submitEditTaskMock).not.toHaveBeenCalled();
  });

  it("FIX 1 — threads the SESSION's (userId, brandId) into submitEditTask (org scope is not caller-controlled)", async () => {
    requireEditorMock.mockResolvedValue({
      userId: "editor-1",
      brandId: "brand-A",
      brandIds: ["brand-A", "brand-platform"],
      headEditorBrandIds: [],
      creatorUserIds: [],
      isHeadEditor: false,
      error: null,
    });
    submitEditTaskMock.mockResolvedValue({ ok: true });

    const res = await callRoute("task-77");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    // The SEAT SET must be passed — without it an editor could submit a task
    // claimed by their id in an org they hold NO seat in. It is the session's
    // seats, never anything from the request body.
    expect(submitEditTaskMock).toHaveBeenCalledWith("task-77", "editor-1", [
      "brand-A",
      "brand-platform",
    ]);
  });

  it("surfaces submitEditTask's status + message on a cross-org 404 (no existence leak)", async () => {
    requireEditorMock.mockResolvedValue({
      userId: "editor-1",
      brandId: "brand-A",
      brandIds: ["brand-A", "brand-platform"],
      headEditorBrandIds: [],
      creatorUserIds: [],
      isHeadEditor: false,
      error: null,
    });
    submitEditTaskMock.mockResolvedValue({
      ok: false,
      status: 404,
      message: "Task not found.",
    });

    const res = await callRoute("task-in-brand-B");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Task not found." });
    // brand-B is in NEITHER seat, so the org fence still refuses it — the seat
    // set widened from one org to this editor's orgs, not to every org.
    expect(submitEditTaskMock).toHaveBeenCalledWith(
      "task-in-brand-B",
      "editor-1",
      ["brand-A", "brand-platform"],
    );
  });
});
