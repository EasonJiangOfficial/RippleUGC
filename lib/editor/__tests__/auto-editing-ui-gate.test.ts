/**
 * The AUTO-EDITING UI gate, and how it relates to the server rule.
 *
 * Owner, 2026-08-18, verbatim: *"I want you to bring auto editing to
 * production basically but for now dont gate it to plans gate it to people
 * with assigned editors"*.
 *
 * ⚠️ UPDATED 2026-08-21. This file used to pin a GAP between the two rules:
 * the server allowed a Pro creator with no assignment, the client did not
 * offer it. Owner, 2026-08-21: *"make sure if theres no editors assigned to
 * creators htey dont see a place to submit clips for videos to be edited
 * across all surfaces and also dont see the editing page"*. The SERVER rule
 * was narrowed to match, so the gap is CLOSED and the tests below say so.
 *
 *   canUseEditing(plan, hasAssignedEditor)  — SERVER authorization. An
 *       assigned editor, and nothing else. PATCH /api/posts/[id] HAND_OFF.
 *   canSeeAutoEditingUi(hasAssignedEditor, autoEditingEnabled)  — CLIENT
 *       visibility. The SAME fact, ANDed with the creator's own switch.
 *
 * The load-bearing invariant is UNCHANGED and still the point of this file:
 * the client rule must never admit anyone the server would refuse, or the UI
 * would offer a hand-off the server then 403s. It is asserted exhaustively
 * over every plan below.
 */
import { describe, it, expect } from "vitest";
import { canUseEditing } from "@/lib/editor/editing-access";
import { canSeeAutoEditingUi } from "@/lib/editor/send-clips-copy";
import type { Plan } from "@/lib/plan";

// Main's Plan enum. There is NO `LITE` here — that tier is V2-only and must
// never cross onto main (see CLAUDE.md / the V2 epic).
const PLANS: ReadonlyArray<Plan> = ["FREE", "PRO", "MAX", "ADMIN"];

describe("canSeeAutoEditingUi — the assigned-editor rule", () => {
  it("is true exactly when an editor is assigned, and never reads a plan", () => {
    expect(canSeeAutoEditingUi(true)).toBe(true);
    expect(canSeeAutoEditingUi(false)).toBe(false);
    // Arity is 1: there is no plan argument to accidentally start honouring.
    expect(canSeeAutoEditingUi.length).toBe(1);
  });
});

describe("the UI rule is STRICTLY NARROWER than the server rule", () => {
  it("never admits anyone the server would refuse, for any plan", () => {
    for (const plan of PLANS) {
      for (const assigned of [true, false]) {
        if (canSeeAutoEditingUi(assigned)) {
          expect(canUseEditing(plan, assigned)).toBe(true);
        }
      }
    }
  });

  // ⚠️ WAS "a Pro-tier creator with NO assigned editor is the gap between
  // them", asserting `canUseEditing(plan, false) === true`. The owner closed
  // that gap on 2026-08-21: the SERVER refuses them too now. This is THE
  // behaviour change, named so its intent cannot be misread as a regression.
  it("a PRO creator with no assigned editor is refused by BOTH — the gap is closed (2026-08-21)", () => {
    for (const plan of ["PRO", "MAX", "ADMIN"] as const) {
      expect(canUseEditing(plan, false)).toBe(false);
      expect(canSeeAutoEditingUi(false)).toBe(false);
    }
  });

  it("the two rules now differ ONLY on the creator's own auto-editing switch", () => {
    for (const plan of PLANS) {
      expect(canUseEditing(plan, true)).toBe(true);
      expect(canSeeAutoEditingUi(true, true)).toBe(true);
      // The one and only divergence: a preference, never an authorization.
      expect(canSeeAutoEditingUi(true, false)).toBe(false);
    }
  });

  it("a FREE creator with no editor is refused by BOTH — nothing widened", () => {
    expect(canUseEditing("FREE", false)).toBe(false);
    expect(canSeeAutoEditingUi(false)).toBe(false);
  });

  it("an assigned editor unlocks both, regardless of plan", () => {
    for (const plan of PLANS) {
      expect(canUseEditing(plan, true)).toBe(true);
      expect(canSeeAutoEditingUi(true)).toBe(true);
    }
  });
});
