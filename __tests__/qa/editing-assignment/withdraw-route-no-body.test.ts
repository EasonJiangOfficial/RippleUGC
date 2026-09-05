/**
 * editing-assignment-01 — the creator cannot withdraw from either UI.
 *
 * Both call sites send a bare DELETE with no body
 * (components/posts/use-awaiting-editor.ts:224,
 * components/posts/PostEditRequestSection.tsx:259). The route's own docblock
 * promises "An absent or unparseable body is treated as 'no reason given',
 * never as an error", but `parseJsonBody` throws on an empty body and
 * `routeHandler` turns that into 400 {"error":"Invalid JSON body"}
 * (lib/api/json-boundary.ts:55-60, :170). Black-box: `curl -X DELETE
 * /api/editing/requests/<id>` on the lane → 400 Invalid JSON body; the same
 * call with `-d '{}'` → 200.
 */
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/editor/creator-session", () => ({
  requireCreatorWithPlan: vi.fn(async () => ({ userId: "u_creator", plan: "MAX", creditMetered: true, trialFunded: false, error: null })),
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

describe("editing-assignment-01: DELETE /api/editing/requests/[id] with no body", () => {
  it("withdraws (the shape both client call sites send) instead of answering 400 Invalid JSON body", async () => {
    const req = new NextRequest("http://localhost/api/editing/requests/r1", { method: "DELETE" });
    const res = await DELETE(req, { params: Promise.resolve({ id: "r1" }) });
    const body = await res.json();
    // FAILS TODAY: 400 {"error":"Invalid JSON body"} and cancelEditRequestByCreator is never reached.
    expect({ status: res.status, body }).toEqual({ status: 200, body: { ok: true, refundedCredits: 4 } });
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
