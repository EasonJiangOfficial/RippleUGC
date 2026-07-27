/**
 * Tests for PATCH+DELETE /api/community/member/progress-log/[id] — the
 * member's own-entry edit (same-day window) and delete. Self-scope + edit-
 * window enforcement lives in lib/community/member-progress-log.ts; the
 * route only translates the result codes.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { requireSessionMock, svc } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  svc: {
    updateMemberProgressLogEntry: vi.fn(),
    deleteMemberProgressLogEntry: vi.fn(),
  },
}));
vi.mock("@/lib/session", () => ({ requireSession: requireSessionMock }));
vi.mock("@/lib/community/member-progress-log", () => svc);

import { PATCH, DELETE } from "@/app/api/community/member/progress-log/[id]/route";

const OK_SESSION = { userId: "member-1", error: undefined };
const params = (id = "e1") => ({ params: Promise.resolve({ id }) });

function patchReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/community/member/progress-log/e1", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue(OK_SESSION);
});

describe("PATCH /api/community/member/progress-log/[id]", () => {
  it("401s with no session", async () => {
    requireSessionMock.mockResolvedValue({
      userId: null,
      error: new Response(null, { status: 401 }),
    });
    const res = await PATCH(patchReq({ body: "edit" }), params());
    expect(res.status).toBe(401);
    expect(svc.updateMemberProgressLogEntry).not.toHaveBeenCalled();
  });

  it("400s an empty body", async () => {
    const res = await PATCH(patchReq({ body: "  " }), params());
    expect(res.status).toBe(400);
    expect(svc.updateMemberProgressLogEntry).not.toHaveBeenCalled();
  });

  it("403/404 on someone else's entry id (self-scope guard reported by the lib)", async () => {
    svc.updateMemberProgressLogEntry.mockResolvedValue({
      error: "Entry not found",
      status: 404,
    });
    const res = await PATCH(patchReq({ body: "edit" }), params("someone-elses"));
    expect(res.status).toBe(404);
  });

  it("404 on a LEADER-authored entry (a member can never edit a leader's note)", async () => {
    svc.updateMemberProgressLogEntry.mockResolvedValue({
      error: "Entry not found",
      status: 404,
    });
    const res = await PATCH(patchReq({ body: "edit" }), params("leader-entry"));
    expect(res.status).toBe(404);
  });

  it("409s once entryDate !== today (edit window closed)", async () => {
    svc.updateMemberProgressLogEntry.mockResolvedValue({
      error: "Today's entry has closed for editing",
      status: 409,
    });
    const res = await PATCH(patchReq({ body: "edit" }), params());
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("Today's entry has closed for editing");
  });

  it("200s a successful same-day self-edit", async () => {
    svc.updateMemberProgressLogEntry.mockResolvedValue({ error: null });
    const res = await PATCH(patchReq({ body: "edited text" }), params());
    expect(res.status).toBe(200);
    expect(svc.updateMemberProgressLogEntry).toHaveBeenCalledWith(
      "e1",
      "member-1",
      "edited text",
    );
  });
});

describe("DELETE /api/community/member/progress-log/[id]", () => {
  it("401s with no session", async () => {
    requireSessionMock.mockResolvedValue({
      userId: null,
      error: new Response(null, { status: 401 }),
    });
    const res = await DELETE(
      new NextRequest("http://localhost/api/community/member/progress-log/e1", {
        method: "DELETE",
      }),
      params(),
    );
    expect(res.status).toBe(401);
    expect(svc.deleteMemberProgressLogEntry).not.toHaveBeenCalled();
  });

  it("403/404 on someone else's entry id", async () => {
    svc.deleteMemberProgressLogEntry.mockResolvedValue({
      error: "Entry not found",
      status: 404,
    });
    const res = await DELETE(
      new NextRequest("http://localhost/api/community/member/progress-log/x", {
        method: "DELETE",
      }),
      params("x"),
    );
    expect(res.status).toBe(404);
  });

  it("409s once entryDate !== today (same edit-window rule as PATCH)", async () => {
    svc.deleteMemberProgressLogEntry.mockResolvedValue({
      error: "Today's entry has closed for editing",
      status: 409,
    });
    const res = await DELETE(
      new NextRequest("http://localhost/api/community/member/progress-log/e1", {
        method: "DELETE",
      }),
      params(),
    );
    expect(res.status).toBe(409);
  });

  it("200s a successful same-day self-delete", async () => {
    svc.deleteMemberProgressLogEntry.mockResolvedValue({ error: null });
    const res = await DELETE(
      new NextRequest("http://localhost/api/community/member/progress-log/e1", {
        method: "DELETE",
      }),
      params(),
    );
    expect(res.status).toBe(200);
    expect(svc.deleteMemberProgressLogEntry).toHaveBeenCalledWith("e1", "member-1");
  });
});
