/**
 * P0 REGRESSION (PR #1349) — the publish worker must HOLD a post that is out at
 * an editor, because while it is, `videoId` holds the creator's RAW clips.
 *
 * Two halves:
 *   1. The predicate the worker gates on (`isOutAtEditor`), driven by the REAL
 *      state machines, so "what moves a row out of EDITING" is asserted rather
 *      than assumed. This is what makes the gate safe: an accepted delivery
 *      sits in FEEDBACK, so gating on EDITING can never strand it.
 *   2. A SOURCE pin that the worker actually calls it before publishing.
 *      worker/index.ts cannot be imported into vitest (it constructs BullMQ
 *      Workers / live Redis connections at module load), so the wiring is pinned
 *      at the source level — the same technique as
 *      worker/__tests__/pending-approval-not-claimable.regression.test.ts.
 *      SIMULATION CAVEAT: half 2 asserts the source encodes the guard, not the
 *      worker's runtime behavior against Postgres/Redis.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { isOutAtEditor } from "@/lib/posts/editor-hold";
import { planFootageTransition } from "@/lib/footage/workflow";
import { planEditorTransition } from "@/lib/editor/workflow";
import { finishDeadlinePatch } from "@/lib/editor/deadlines";

describe("isOutAtEditor — driven by the real footage/editor state machines", () => {
  it("HAND_OFF of raw clips puts the row out at the editor (held)", () => {
    const plan = planFootageTransition(
      { creativePhase: "NOT_STARTED", editorState: "NOT_STARTED", hasVideo: true },
      "HAND_OFF",
    );
    expect(plan.ok).toBe(true);
    const row = { creativePhase: "NOT_STARTED", ...(plan.ok ? plan.patch : {}) };
    expect(row.creativePhase).toBe("EDITING");
    expect(isOutAtEditor(row)).toBe(true);
  });

  it("the editor's FINISH releases the hold (EDITING → FEEDBACK)", () => {
    // An in-progress named job carries START's delivery clock; the clock, not
    // the column, is what says it is out (2026-10-13).
    const started = { editorState: "IN_PROGRESS", creativePhase: "EDITING", editDeliveryDueAt: new Date() };
    const plan = planEditorTransition(
      started,
      "FINISH",
      { now: new Date(), editorUserId: "editor-1" },
    );
    expect(plan.ok).toBe(true);
    // app/api/editor/videos/[id]/route.ts writes the plan AND clears the clocks.
    const row = { ...started, ...(plan.ok ? plan.patch : {}), ...finishDeadlinePatch() };
    expect(row.creativePhase).toBe("FEEDBACK");
    expect(isOutAtEditor(row)).toBe(false);
  });

  it("accepting the delivery ('Use this video' = PATCH { videoId }) leaves the row publishable", () => {
    // The accept is a plain videoId attach — it does NOT touch creativePhase,
    // and APPROVE only stamps footageApprovedAt. So the row stays FEEDBACK.
    const approved = planFootageTransition(
      { creativePhase: "FEEDBACK", editorState: "DONE", hasVideo: true },
      "APPROVE",
    );
    expect(approved.ok).toBe(true);
    const row = {
      creativePhase: "FEEDBACK",
      videoId: "vid-edited",
      ...(approved.ok ? approved.patch : {}),
    };
    expect(row.creativePhase).toBe("FEEDBACK");
    expect(isOutAtEditor(row)).toBe(false);
  });

  it("a revision request sends it back out to the editor (held again)", () => {
    const plan = planFootageTransition(
      { creativePhase: "FEEDBACK", editorState: "DONE", hasVideo: true },
      "REQUEST_REVISION",
    );
    expect(plan.ok).toBe(true);
    const row = { creativePhase: "FEEDBACK", ...(plan.ok ? plan.patch : {}) };
    expect(isOutAtEditor(row)).toBe(true);
  });

  it("posts with no editor involvement are never held", () => {
    for (const phase of ["NOT_STARTED", "FILMING", "FEEDBACK", "POSTED", "ERROR"]) {
      expect(isOutAtEditor({ creativePhase: phase })).toBe(false);
    }
    expect(isOutAtEditor({})).toBe(false);
    expect(isOutAtEditor({ creativePhase: null })).toBe(false);
  });
});

describe("worker/index.ts wiring (source pin)", () => {
  const workerSource = readFileSync(join(__dirname, "..", "index.ts"), "utf8");

  it("imports the shared predicate rather than re-deriving the rule", () => {
    expect(workerSource).toContain('from "@/lib/posts/editor-hold"');
  });

  // The worker now gates on `editorHoldReason` (the phase hold PLUS the
  // delivered-but-unaccepted hold — worker/__tests__/unaccepted-edit-hold.test.ts).
  // `isOutAtEditor` is still the phase half and is still asserted above.
  it("returns without publishing when the post is out at an editor", () => {
    const guard = /const editorHold = editorHoldReason\(post\);[\s\S]{0,900}?return;/;
    expect(guard.test(workerSource)).toBe(true);
  });

  it("the guard runs BEFORE the atomic publish claim", () => {
    const guardAt = workerSource.indexOf("editorHoldReason(post)");
    const claimAt = workerSource.indexOf("publishJobId: post.publishJobId");
    expect(guardAt).toBeGreaterThan(-1);
    expect(claimAt).toBeGreaterThan(-1);
    expect(guardAt).toBeLessThan(claimAt);
  });
});
