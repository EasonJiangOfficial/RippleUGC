import { describe, expect, it } from "vitest";
import { editorHoldReason, isOutAtEditor, NOT_OUT_AT_EDITOR_WHERE, OUT_AT_EDITOR_WHERE } from "../editor-hold";
import { planEditorTransition } from "@/lib/editor/workflow";
import { withdrawRefusal } from "@/lib/editing/withdraw-refusal";
import { resolveEditingState } from "@/components/creator-editing/editing-queue-format";

const now = new Date("2026-09-07T08:00:00Z");
const assigned = { creativePhase: "FILMING", editClaimDueAt: now, editDeliveryDueAt: null, plannedEditRequests: [], editorState: "NOT_STARTED", videoId: "raw", editedVideoId: null };

describe("board columns are independent of real editor jobs", () => {
  it("keeps a named handoff held and visible after a manual move", () => {
    expect(isOutAtEditor(assigned)).toBe(true);
    expect(editorHoldReason(assigned)).not.toBeNull();
    expect(resolveEditingState(assigned)).toBe("AWAITING_EDITOR");
    expect(withdrawRefusal(assigned)).toBeNull();
    expect(planEditorTransition(assigned, "START", { now, editorUserId: "editor" }).ok).toBe(true);
  });
  it("finishes an active job without overriding the creator's chosen column", () => {
    const plan = planEditorTransition({ ...assigned, editorState: "IN_PROGRESS", editClaimDueAt: null, editDeliveryDueAt: now, editStartedAt: now }, "FINISH", { now, editorUserId: "editor" });
    expect(plan.ok).toBe(true);
    if (plan.ok) { expect(plan.patch.editorState).toBe("DONE"); expect(plan.patch).not.toHaveProperty("creativePhase"); }
  });
  it("still moves the default Editing column to Feedback on finish", () => {
    const plan = planEditorTransition({ ...assigned, creativePhase: "EDITING", editorState: "IN_PROGRESS" }, "FINISH", { now, editorUserId: "editor" });
    expect(plan.ok && plan.patch.creativePhase).toBe("FEEDBACK");
  });
  it.each(["AVAILABLE", "CLAIMED"])("holds a moved pool job with status %s without placing it in the named queue", (status) => {
    const post = { creativePhase: "EDITING", videoId: "raw", plannedEditRequests: [{ status }] };
    expect(isOutAtEditor(post)).toBe(false);
    expect(editorHoldReason(post)).not.toBeNull();
    expect(editorHoldReason({ ...post, creativePhase: "READY" })).not.toBeNull();
  });
  it.each(["CANCELLED", "DELIVERED"])("does not strand pool history %s in Editing", (status) => {
    expect(editorHoldReason({ creativePhase: "EDITING", videoId: "raw", plannedEditRequests: [{ status }] })).toBeNull();
  });
  it("the column alone is never a job; the clock is (owner, 2026-10-13)", () => {
    expect(isOutAtEditor({ creativePhase: "EDITING", plannedEditRequests: [] })).toBe(false);
    expect(editorHoldReason({ creativePhase: "EDITING", videoId: "own-cut", plannedEditRequests: [] })).toBeNull();
    expect(isOutAtEditor({ ...assigned, plannedEditRequests: [{ status: "CANCELLED" }] })).toBe(true);
    expect(isOutAtEditor({ ...assigned, editClaimDueAt: null })).toBe(false);
  });
  it("uses the exact inverse of the named queue predicate for recovery", () => {
    expect(NOT_OUT_AT_EDITOR_WHERE).toEqual({ NOT: OUT_AT_EDITOR_WHERE });
  });
});
