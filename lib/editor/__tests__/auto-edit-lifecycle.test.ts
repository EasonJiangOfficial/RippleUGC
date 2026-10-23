/**
 * lib/editor/auto-edit.ts — THE OPTIONAL AUTOMATED EDITING STAGE, PINNED.
 *
 * Owner, 2026-08-03: *"that should be sent to the editor for an optional auto
 * editing stage, have a toggle for people to enable it."*
 *
 * Three properties carry this whole feature, and each has its own describe
 * block below:
 *
 *   1. OFF IS THE DEFAULT. "Optional… for people to ENABLE it" means the only
 *      input that produces a queued automated pass is an explicit `true`.
 *   2. THE STAGE IS ORTHOGONAL TO `status`. It is not a fifth status value, and
 *      an auto-edit request stays in the human pool — which is what stops a
 *      paid request being stranded by a feature whose engine does not exist.
 *   3. THE TRANSITION TABLE IS CLOSED. Terminal is terminal, and `null` (the
 *      creator never consented) can never be moved into the lifecycle.
 */
import { describe, it, expect } from "vitest";
import {
  AUTO_EDIT_STAGE,
  AUTO_EDIT_STAGES,
  AUTO_EDIT_STAGE_LABEL,
  TERMINAL_AUTO_EDIT_STAGES,
  canTransitionAutoEditStage,
  initialAutoEditStage,
  isAutoEditPairCoherent,
  isAutoEditStage,
  isAwaitingAutoEdit,
  isTerminalAutoEditStage,
  nextAutoEditStages,
  type AutoEditStage,
} from "@/lib/editor/auto-edit";
import { EDIT_REQUEST_STATUS } from "@/lib/editor/requests";

describe("the toggle is OFF by default — the product decision, pinned", () => {
  it("only an explicit `true` queues an automated pass", () => {
    // This is the assertion the whole feature turns on. An automated edit that
    // ran because nobody opted OUT would be a surprise performed on a
    // creator's raw material.
    expect(initialAutoEditStage(true)).toBe(AUTO_EDIT_STAGE.PENDING);
  });

  it("false, null, undefined and a missing argument ALL mean no stage", () => {
    expect(initialAutoEditStage(false)).toBeNull();
    expect(initialAutoEditStage(null)).toBeNull();
    expect(initialAutoEditStage(undefined)).toBeNull();
    // A caller that forgets the field entirely gets OFF, not ON.
    expect(initialAutoEditStage(undefined as boolean | undefined)).toBeNull();
  });

  it("is not truthiness — a truthy non-boolean does NOT opt a creator in", () => {
    // `autoEdit === true`, not `Boolean(autoEdit)`. A stray "false" string from
    // a query param, or a 1 from a JSON coercion, must not enrol someone.
    expect(initialAutoEditStage("true" as unknown as boolean)).toBeNull();
    expect(initialAutoEditStage(1 as unknown as boolean)).toBeNull();
    expect(initialAutoEditStage("false" as unknown as boolean)).toBeNull();
    expect(initialAutoEditStage({} as unknown as boolean)).toBeNull();
  });
});

describe("consent and state cannot disagree", () => {
  it("autoEdit=false REQUIRES a null stage", () => {
    expect(isAutoEditPairCoherent({ autoEdit: false, autoEditStage: null })).toBe(
      true,
    );
    // A stage on a request whose creator never enabled the toggle is an
    // automated edit queued over someone's footage without their consent.
    for (const stage of AUTO_EDIT_STAGES) {
      expect(
        isAutoEditPairCoherent({ autoEdit: false, autoEditStage: stage }),
      ).toBe(false);
    }
  });

  it("autoEdit=true REQUIRES a known stage", () => {
    for (const stage of AUTO_EDIT_STAGES) {
      expect(
        isAutoEditPairCoherent({ autoEdit: true, autoEditStage: stage }),
      ).toBe(true);
    }
    // Enabled but in no queue: silently inert.
    expect(isAutoEditPairCoherent({ autoEdit: true, autoEditStage: null })).toBe(
      false,
    );
    // Enabled with a stage nothing recognises: invisible to the queue read.
    expect(
      isAutoEditPairCoherent({ autoEdit: true, autoEditStage: "QUEUED" }),
    ).toBe(false);
  });

  it("agrees with initialAutoEditStage for both toggle positions", () => {
    // The two functions are the pair a submit path uses together, so their
    // agreement is the property — not either one alone.
    for (const autoEdit of [true, false]) {
      expect(
        isAutoEditPairCoherent({
          autoEdit,
          autoEditStage: initialAutoEditStage(autoEdit),
        }),
      ).toBe(true);
    }
  });
});

describe("the stage is ORTHOGONAL to the request status", () => {
  it("shares NO value with EDIT_REQUEST_STATUS", () => {
    // If a stage name collided with a status name, a `where` clause written
    // against the wrong column would silently match. Derived from both closed
    // sets, so adding a colliding value to EITHER goes red.
    const statuses = new Set<string>(Object.values(EDIT_REQUEST_STATUS));
    const collisions = AUTO_EDIT_STAGES.filter((s) => statuses.has(s));
    expect(collisions).toEqual([]);
  });

  it("has no stage that could be mistaken for a fifth status", () => {
    // The design decision, stated as an assertion: `status` stays four values.
    // An auto-edit request is AVAILABLE like any other and is therefore still
    // reachable by both Q14 sweeps — which is what stops it being stranded
    // with the creator's 4 credits spent, given no engine exists to move it on.
    expect(Object.values(EDIT_REQUEST_STATUS).sort()).toEqual([
      "AVAILABLE",
      "CANCELLED",
      "CLAIMED",
      "DELIVERED",
    ]);
    expect(AUTO_EDIT_STAGES).not.toContain(
      EDIT_REQUEST_STATUS.AVAILABLE as unknown as AutoEditStage,
    );
  });
});

describe("the transition table is closed", () => {
  it("PENDING can be taken by a worker, superseded by a human, or refused", () => {
    expect(
      canTransitionAutoEditStage(AUTO_EDIT_STAGE.PENDING, AUTO_EDIT_STAGE.RUNNING),
    ).toBe(true);
    expect(
      canTransitionAutoEditStage(AUTO_EDIT_STAGE.PENDING, AUTO_EDIT_STAGE.SKIPPED),
    ).toBe(true);
    expect(
      canTransitionAutoEditStage(AUTO_EDIT_STAGE.PENDING, AUTO_EDIT_STAGE.FAILED),
    ).toBe(true);
    // PENDING → COMPLETE would mean "finished without ever running".
    expect(
      canTransitionAutoEditStage(AUTO_EDIT_STAGE.PENDING, AUTO_EDIT_STAGE.COMPLETE),
    ).toBe(false);
  });

  it("RUNNING may only end in its own outcome — never SKIPPED", () => {
    expect(
      canTransitionAutoEditStage(AUTO_EDIT_STAGE.RUNNING, AUTO_EDIT_STAGE.COMPLETE),
    ).toBe(true);
    expect(
      canTransitionAutoEditStage(AUTO_EDIT_STAGE.RUNNING, AUTO_EDIT_STAGE.FAILED),
    ).toBe(true);
    // A human claiming mid-run must not erase the fact that a pass was
    // running; there is no cancellation channel to a worker that does not
    // exist yet.
    expect(
      canTransitionAutoEditStage(AUTO_EDIT_STAGE.RUNNING, AUTO_EDIT_STAGE.SKIPPED),
    ).toBe(false);
    expect(
      canTransitionAutoEditStage(AUTO_EDIT_STAGE.RUNNING, AUTO_EDIT_STAGE.PENDING),
    ).toBe(false);
  });

  it("every terminal stage really is terminal — derived, not listed", () => {
    for (const stage of TERMINAL_AUTO_EDIT_STAGES) {
      expect(isTerminalAutoEditStage(stage)).toBe(true);
      expect(nextAutoEditStages(stage)).toEqual([]);
      for (const to of AUTO_EDIT_STAGES) {
        expect({ stage, to, ok: canTransitionAutoEditStage(stage, to) }).toEqual({
          stage,
          to,
          ok: false,
        });
      }
    }
  });

  it("the non-terminal stages are exactly PENDING and RUNNING", () => {
    const nonTerminal = AUTO_EDIT_STAGES.filter((s) => !isTerminalAutoEditStage(s));
    expect([...nonTerminal].sort()).toEqual(["PENDING", "RUNNING"]);
    // …and each of them actually has somewhere to go, so neither is a dead end
    // that a request could sit in forever.
    for (const stage of nonTerminal) {
      expect(nextAutoEditStages(stage).length).toBeGreaterThan(0);
    }
  });

  it("null has NO transitions — consent is not retroactively inferable", () => {
    // A creator who left the toggle off can never be moved into the automated
    // lifecycle after the fact.
    for (const to of AUTO_EDIT_STAGES) {
      expect(canTransitionAutoEditStage(null, to)).toBe(false);
      expect(canTransitionAutoEditStage(undefined, to)).toBe(false);
    }
    expect(nextAutoEditStages(null)).toEqual([]);
  });

  it("refuses an unknown stage on BOTH ends of a transition", () => {
    expect(
      canTransitionAutoEditStage("QUEUED" as AutoEditStage, AUTO_EDIT_STAGE.RUNNING),
    ).toBe(false);
    expect(
      canTransitionAutoEditStage(AUTO_EDIT_STAGE.PENDING, "DONE" as AutoEditStage),
    ).toBe(false);
  });

  it("no stage can reach itself — a no-op is not a transition", () => {
    for (const stage of AUTO_EDIT_STAGES) {
      expect({ stage, ok: canTransitionAutoEditStage(stage, stage) }).toEqual({
        stage,
        ok: false,
      });
    }
  });
});

describe("the queue predicate", () => {
  it("is PENDING and ONLY pending", () => {
    expect(isAwaitingAutoEdit(AUTO_EDIT_STAGE.PENDING)).toBe(true);
    for (const stage of AUTO_EDIT_STAGES.filter(
      (s) => s !== AUTO_EDIT_STAGE.PENDING,
    )) {
      expect({ stage, awaiting: isAwaitingAutoEdit(stage) }).toEqual({
        stage,
        awaiting: false,
      });
    }
    // A request whose creator never enabled the toggle is not awaiting
    // anything — this is what keeps the (future) worker's queue read from
    // sweeping up every request in the table.
    expect(isAwaitingAutoEdit(null)).toBe(false);
    expect(isAwaitingAutoEdit(undefined)).toBe(false);
  });
});

describe("the stage vocabulary", () => {
  it("recognises exactly the five known stages and nothing else", () => {
    for (const stage of AUTO_EDIT_STAGES) expect(isAutoEditStage(stage)).toBe(true);
    for (const bad of ["", "pending", "QUEUED", "AVAILABLE", null, undefined]) {
      expect({ bad, known: isAutoEditStage(bad) }).toEqual({ bad, known: false });
    }
  });

  it("gives every stage creator-facing copy — no raw enum reaches the UI", () => {
    // Derived from the set, so a sixth stage added without copy goes red
    // instead of rendering "RUNNING" at a creator.
    for (const stage of AUTO_EDIT_STAGES) {
      const label = AUTO_EDIT_STAGE_LABEL[stage];
      expect(typeof label).toBe("string");
      expect(label.length).toBeGreaterThan(0);
      expect(label).not.toBe(stage);
      expect(label).not.toMatch(/^[A-Z_]+$/);
    }
  });
});
