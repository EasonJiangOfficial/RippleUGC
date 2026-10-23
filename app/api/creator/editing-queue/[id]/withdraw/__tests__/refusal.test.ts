/**
 * The withdraw guard. Yanking a job an editor has already opened destroys work
 * with no notice, so the refusal is the whole feature.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { withdrawRefusal } from "@/lib/editing/withdraw-refusal";

const findPost = vi.hoisted(() => vi.fn());
const updatePost = vi.hoisted(() => vi.fn());
const cancelPoolRequest = vi.hoisted(() => vi.fn());

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ userId: "creator-1", error: null })),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: {
      findFirst: (...args: unknown[]) => findPost(...args),
      updateMany: (...args: unknown[]) => updatePost(...args),
    },
  },
}));
vi.mock("@/lib/editor/requests", () => ({
  cancelEditRequestByCreator: (...args: unknown[]) => cancelPoolRequest(...args),
}));

import { POST } from "@/app/api/creator/editing-queue/[id]/withdraw/route";

const params = { params: Promise.resolve({ id: "post-1" }) };

beforeEach(() => {
  vi.clearAllMocks();
  updatePost.mockResolvedValue({ count: 1 });
  cancelPoolRequest.mockResolvedValue({ ok: true, refundedCredits: 4 });
});

describe("withdrawRefusal", () => {
  it("allows a pull-back only from a named job out (clock) + NOT_STARTED + nothing delivered", () => {
    expect(
      withdrawRefusal({
        creativePhase: "EDITING",
        editClaimDueAt: new Date("2099-01-01T00:00:00Z"),
        editorState: "NOT_STARTED",
        editedVideoId: null,
      }),
    ).toBeNull();
    // A card only DRAGGED into Editing has nothing to pull back (2026-10-13).
    expect(
      withdrawRefusal({ creativePhase: "EDITING", editorState: "NOT_STARTED", editedVideoId: null }),
    ).toMatch(/not with your editor/);
  });

  it("refuses once the editor has started", () => {
    expect(
      withdrawRefusal({
        creativePhase: "EDITING",
        editDeliveryDueAt: new Date("2099-01-01T00:00:00Z"),
        editorState: "IN_PROGRESS",
        editedVideoId: null,
      }),
    ).toMatch(/already started/);
  });

  it("refuses a post that is not with an editor", () => {
    expect(
      withdrawRefusal({
        creativePhase: "FILMING",
        editorState: "NOT_STARTED",
        editedVideoId: null,
      }),
    ).toMatch(/not with your editor/);
  });

  it("refuses once a cut has come back, and points at the real choices", () => {
    expect(
      withdrawRefusal({
        creativePhase: "FEEDBACK",
        editorState: "DONE",
        editedVideoId: "cut",
      }),
    ).toMatch(/ask for changes/i);
  });

  it("says nothing about credits or refunds", () => {
    const all = [
      withdrawRefusal({ creativePhase: "EDITING", editorState: "IN_PROGRESS", editedVideoId: null }),
      withdrawRefusal({ creativePhase: "FILMING", editorState: "NOT_STARTED", editedVideoId: null }),
      withdrawRefusal({ creativePhase: "FEEDBACK", editorState: "DONE", editedVideoId: "c" }),
    ].join(" ");
    expect(all.toLowerCase()).not.toContain("credit");
    expect(all.toLowerCase()).not.toContain("refund");
  });
});

describe("POST /api/creator/editing-queue/[id]/withdraw", () => {
  it("withdraws the creator's still-available pool request shown as awaiting an editor", async () => {
    findPost.mockResolvedValue({
      id: "post-1",
      publishTransport: null,
      creativePhase: "FILMING",
      editorState: "NOT_STARTED",
      editedVideoId: null,
      editClaimDueAt: null,
      editDeliveryDueAt: null,
      plannedEditRequests: [
        { id: "request-2", status: "AVAILABLE" },
        { id: "request-1", status: "AVAILABLE" },
      ],
    });

    const response = await POST(
      new NextRequest("http://localhost/api/creator/editing-queue/post-1/withdraw", {
        method: "POST",
      }),
      params,
    );

    expect(response.status).toBe(200);
    expect(cancelPoolRequest).toHaveBeenCalledWith("request-1", "creator-1");
    expect(updatePost).not.toHaveBeenCalled();
  });

  it("propagates the pool CAS refusal once an editor has claimed the request", async () => {
    findPost.mockResolvedValue({
      id: "post-1",
      publishTransport: null,
      creativePhase: "FILMING",
      editorState: "NOT_STARTED",
      editedVideoId: null,
      editClaimDueAt: null,
      editDeliveryDueAt: null,
      plannedEditRequests: [
        { id: "available-1", status: "AVAILABLE" },
        { id: "claimed-1", status: "CLAIMED" },
      ],
    });
    cancelPoolRequest.mockResolvedValue({
      ok: false,
      status: 409,
      message: "This request has already been claimed by an editor and can no longer be withdrawn.",
    });

    const response = await POST(
      new NextRequest("http://localhost/api/creator/editing-queue/post-1/withdraw", {
        method: "POST",
      }),
      params,
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ error: expect.stringMatching(/claimed/) });
    expect(cancelPoolRequest).toHaveBeenCalledWith("claimed-1", "creator-1");
    expect(updatePost).not.toHaveBeenCalled();
  });
});
