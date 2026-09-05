/**
 * editing-assignment-14 (BLOCKER) — a planner row sent to the Ripple pool is
 * NOT held at publish time. The /editing board's send panel goes through
 * `PATCH /api/posts/[id] { footageAction: "HAND_OFF", handOffEditorUserId:
 * "ripple:pool" }`; that arm calls createEditRequest WITHOUT `autoEdit`
 * (app/api/posts/[id]/route.ts:1887-1907) and deliberately leaves the row at
 * creativePhase FILMING. The worker's two holds are then both inert:
 * evaluateEditGates only governs `autoEdit: true` (lib/posts/edit-gates.ts:300-322)
 * and editorHoldReason only fires on EDITING or an unaccepted cut
 * (lib/posts/editor-hold.ts). At the slot the raw clips publish while the paid
 * pool job is CLAIMED.
 *
 * Black-box on the lane (b13-pool-hold.mts): post qa-ea-b13-post-6, request
 * er_9a41… {autoEdit:false, creditsCharged:4, CLAIMED by E1}; the worker's own
 * selects (EDIT_GATE_POST_SELECT / EDIT_GATE_REQUEST_SELECT) evaluated exactly
 * as worker/index.ts:784 and :837 do → applies:false, editorHoldReason null.
 */
import { describe, expect, it } from "vitest";
import { evaluateEditGates } from "@/lib/posts/edit-gates";
import { editorHoldReason } from "@/lib/posts/editor-hold";

describe("editing-assignment-14: a live pool claim must hold the post's raw clips", () => {
  it("worker/index.ts's two gates hold a FILMING row whose pool request is CLAIMED", () => {
    const post = { status: "SCHEDULED", videoId: "raw", scheduledAt: new Date(Date.now() + 3600_000), reviewDecidedVideoId: null, creativePhase: "FILMING", editedVideoId: null };
    const requests = [{ autoEdit: false, status: "CLAIMED" }];
    const gate = evaluateEditGates(post, requests);
    const heldByGates = gate.applies && !gate.mayPublish;
    // MOVED: the production caller (worker/index.ts:837) passes the linked
    // requests ON the same post object it selected at :689, so the fixture
    // now matches the production call. worker/__tests__/open-edit-request-hold.source.test.ts
    // pins that the worker really does pass the relation.
    const heldByRoundTrip =
      editorHoldReason({ ...post, plannedEditRequests: requests }) !== null;
    // FAILS TODAY: neither hold applies, so the worker publishes the raw clips.
    expect(heldByGates || heldByRoundTrip).toBe(true);
  });
});
