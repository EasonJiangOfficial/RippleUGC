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
/** A named job's clock. Since 2026-10-13 it, not the Editing column, is what
 * says the post is with an editor (lib/posts/editor-hold.ts). */
const OUT = new Date("2099-01-01T00:00:00Z");

describe("planEditorTransition · START", () => {
  it("NOT_STARTED (EDITING) → IN_PROGRESS with editStartedAt + editedByUserId", () => {
    const plan = planEditorTransition(
      { editorState: "NOT_STARTED", creativePhase: "EDITING", editClaimDueAt: OUT },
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
      { editorState: "IN_PROGRESS", creativePhase: "EDITING", editDeliveryDueAt: OUT },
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

  it("cannot Start a row with no job clock out (409)", () => {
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
      { editorState: "IN_PROGRESS", creativePhase: "EDITING", editDeliveryDueAt: OUT },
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
        // No start stamp + no session breaks in CTX → 0 net accumulated.
        editNetMs: 0,
        editBreakCount: 0,
      },
    });
  });

  it("FINISH accumulates NET time (gross − breaks) onto prior editNetMs + break count", () => {
    const start = new Date("2026-07-03T11:00:00Z"); // 60 min before CTX.now
    const plan = planEditorTransition(
      {
        editorState: "IN_PROGRESS",
        creativePhase: "EDITING",
        editDeliveryDueAt: OUT,
        editStartedAt: start,
        editNetMs: 5 * 60_000, // prior round already banked 5 min
        editBreakCount: 1,
      },
      "FINISH",
      {
        ...CTX,
        sessionBreakMs: 10 * 60_000, // 10 min paused this round
        sessionBreakCount: 2,
      },
    );
    expect(plan.ok).toBe(true);
    if (plan.ok) {
      // gross 60m − 10m breaks = 50m net this round, + 5m prior = 55m.
      expect(plan.patch.editNetMs).toBe(55 * 60_000);
      expect(plan.patch.editBreakCount).toBe(3); // 1 prior + 2 this round
    }
  });

  it("cannot Finish before Start (NOT_STARTED → 409, no phase flip)", () => {
    const plan = planEditorTransition(
      { editorState: "NOT_STARTED", creativePhase: "EDITING", editClaimDueAt: OUT },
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

  it("cannot Finish an IN_PROGRESS row whose job is no longer out (409)", () => {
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
        { editorState: "NOT_STARTED", creativePhase: "EDITING", editClaimDueAt: OUT },
        "START",
        CTX,
      ),
      planEditorTransition(
        { editorState: "IN_PROGRESS", creativePhase: "EDITING", editDeliveryDueAt: OUT },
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
