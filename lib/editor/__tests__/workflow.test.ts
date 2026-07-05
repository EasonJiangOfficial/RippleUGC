/**
 * Unit tests for the editor row workflow state machine
 * (`planEditorTransition`). Pure, so every branch is exercised directly:
 *
 *   NOT_STARTED --START--> IN_PROGRESS --FINISH--> DONE
 *
 * Covered: happy path stamps, "can't Finish before Start", the reused
 * EDITING→FEEDBACK phase flip on Finish, idempotent double-Start / double-Finish,
 * the "only EDITING rows" guard, and money-freeness of the patch (no pay keys).
 */
import { describe, it, expect } from "vitest";
import { planEditorTransition } from "@/lib/editor/workflow";

const CTX = { now: new Date("2026-07-03T12:00:00Z"), editorUserId: "editor-1" };

describe("planEditorTransition · START", () => {
  it("NOT_STARTED (EDITING) → IN_PROGRESS with editStartedAt + editedByUserId", () => {
    const plan = planEditorTransition(
      { editorState: "NOT_STARTED", creativePhase: "EDITING" },
      "START",
      CTX,
    );
    expect(plan).toEqual({
      ok: true,
      idempotent: false,
      patch: {
        editorState: "IN_PROGRESS",
        editStartedAt: CTX.now,
        editedByUserId: "editor-1",
      },
    });
  });

  it("double-Start (already IN_PROGRESS) is an idempotent no-op (empty patch)", () => {
    const plan = planEditorTransition(
      { editorState: "IN_PROGRESS", creativePhase: "EDITING" },
      "START",
      CTX,
    );
    expect(plan).toEqual({ ok: true, idempotent: true, patch: {} });
  });

  it("cannot Start a row that is already DONE (409)", () => {
    const plan = planEditorTransition(
      { editorState: "DONE", creativePhase: "FEEDBACK" },
      "START",
      CTX,
    );
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.status).toBe(409);
  });

  it("cannot Start a row that is not in the EDITING phase (409)", () => {
    const plan = planEditorTransition(
      { editorState: "NOT_STARTED", creativePhase: "FILMING" },
      "START",
      CTX,
    );
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.status).toBe(409);
  });
});

describe("planEditorTransition · FINISH", () => {
  it("IN_PROGRESS (EDITING) → DONE: stamps editDoneAt AND flips phase to FEEDBACK", () => {
    const plan = planEditorTransition(
      { editorState: "IN_PROGRESS", creativePhase: "EDITING" },
      "FINISH",
      CTX,
    );
    expect(plan).toEqual({
      ok: true,
      idempotent: false,
      patch: {
        editorState: "DONE",
        editDoneAt: CTX.now,
        creativePhase: "FEEDBACK",
        footageApprovedAt: null,
      },
    });
  });

  it("cannot Finish before Start (NOT_STARTED → 409, no phase flip)", () => {
    const plan = planEditorTransition(
      { editorState: "NOT_STARTED", creativePhase: "EDITING" },
      "FINISH",
      CTX,
    );
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.status).toBe(409);
  });

  it("double-Finish (already DONE) is an idempotent no-op (empty patch)", () => {
    const plan = planEditorTransition(
      { editorState: "DONE", creativePhase: "FEEDBACK" },
      "FINISH",
      CTX,
    );
    expect(plan).toEqual({ ok: true, idempotent: true, patch: {} });
  });

  it("cannot Finish an IN_PROGRESS row that somehow left EDITING (409)", () => {
    const plan = planEditorTransition(
      { editorState: "IN_PROGRESS", creativePhase: "POSTED" },
      "FINISH",
      CTX,
    );
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.status).toBe(409);
  });
});

describe("planEditorTransition · money-free", () => {
  it("no patch ever carries a pay/earnings key", () => {
    const plans = [
      planEditorTransition(
        { editorState: "NOT_STARTED", creativePhase: "EDITING" },
        "START",
        CTX,
      ),
      planEditorTransition(
        { editorState: "IN_PROGRESS", creativePhase: "EDITING" },
        "FINISH",
        CTX,
      ),
    ];
    for (const plan of plans) {
      expect(plan.ok).toBe(true);
      if (plan.ok) {
        const keys = Object.keys(plan.patch).join(" ").toLowerCase();
        expect(keys).not.toMatch(/pay|earn|payout|amount|money|price/);
      }
    }
  });
});
