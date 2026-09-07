/**
 * `DELETE /api/editing/requests/[id]` WITH NO BODY IS A VALID WITHDRAW —
 * editing-assignment-01.
 *
 * Both client call sites send a bare DELETE
 * (components/posts/use-awaiting-editor.ts,
 * components/posts/PostEditRequestSection.tsx), which is the ordinary way to
 * write one. `parseJsonBody` threw on the empty body and `routeHandler` mapped
 * that to 400 {"error":"Invalid JSON body"}, so the withdraw never reached
 * `cancelEditRequestByCreator` from EITHER UI: the awaiting-editor card
 * swallowed the error and re-read (the card just stayed "awaiting"), the post
 * panel toasted the raw string, and the creator's 4 credits stayed spent until
 * the 24h claim-timeout sweep. The route's own docblock had promised the
 * opposite: "An absent or unparseable body is treated as 'no reason given',
 * never as an error".
 *
 * The `?? {}` in the handler was written for exactly this and could never run,
 * because the throw happened first.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/editor/creator-session", () => ({
  requireCreatorWithPlan: vi.fn(async () => ({
    userId: "u_creator",
    plan: "MAX",
    creditMetered: true,
    trialFunded: false,
    error: null,
  })),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
}));

const cancel = vi.fn(async () => ({ ok: true as const, refundedCredits: 4 }));
vi.mock("@/lib/editor/requests", () => ({
  EDIT_REVISION_NOTE_MAX: 5000,
  cancelEditRequestByCreator: (...args: unknown[]) => cancel(...(args as [])),
  refundLateEditRequest: vi.fn(),
  repoolLateEditRequest: vi.fn(),
  requestEditRevision: vi.fn(),
}));
vi.mock("@/lib/editor/notifications", () => ({
  notifyEditorRevisionRequested: vi.fn(async () => true),
}));

import { DELETE } from "@/app/api/editing/requests/[id]/route";

const params = { params: Promise.resolve({ id: "r1" }) };

beforeEach(() => vi.clearAllMocks());

describe("editing-assignment-01 — the shape both UIs actually send", () => {
  it("a bare DELETE withdraws and refunds", async () => {
    const res = await DELETE(
      new NextRequest("http://localhost/api/editing/requests/r1", {
        method: "DELETE",
      }),
      params,
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true, refundedCredits: 4 });
    expect(cancel).toHaveBeenCalledTimes(1);
    // "No reason given", which is what an absent body means here — the reason
    // is optional on the creator's side by design.
    expect(cancel).toHaveBeenCalledWith("r1", "u_creator", {
      reasonCode: null,
      reasonNote: null,
    });
  });

  it("a DELETE that DOES carry a reason still records it", async () => {
    const res = await DELETE(
      new NextRequest("http://localhost/api/editing/requests/r1", {
        method: "DELETE",
        body: JSON.stringify({ reasonCode: "WRONG_FOOTAGE" }),
        headers: { "content-type": "application/json" },
      }),
      params,
    );

    expect(res.status).toBe(200);
    expect(cancel).toHaveBeenCalledWith("r1", "u_creator", {
      reasonCode: "WRONG_FOOTAGE",
      reasonNote: null,
    });
  });

  it("an empty `{}` body behaves identically — the two clients must agree", async () => {
    const res = await DELETE(
      new NextRequest("http://localhost/api/editing/requests/r1", {
        method: "DELETE",
        body: "{}",
        headers: { "content-type": "application/json" },
      }),
      params,
    );

    expect(res.status).toBe(200);
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
