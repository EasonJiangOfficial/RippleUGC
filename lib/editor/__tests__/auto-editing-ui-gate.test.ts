/**
 * The AUTO-EDITING UI gate, and how it relates to the server rule.
 *
 * Owner, 2026-08-18, verbatim: *"I want you to bring auto editing to
 * production basically but for now dont gate it to plans gate it to people
 * with assigned editors"*.
 *
 * ⚠️ UPDATED TWICE. BOTH RULINGS RECORDED.
 *
 * 2026-08-21 — this file used to pin a GAP between the two rules: the server
 * allowed a Pro creator with no assignment, the client did not offer it.
 * Owner: *"make sure if theres no editors assigned to creators htey dont see a
 * place to submit clips for videos to be edited across all surfaces and also
 * dont see the editing page"*. The SERVER rule was narrowed to match and the
 * gap was closed by DELETING the plan arm.
 *
 * 2026-08-27 — owner: *"on v2 though it doesnt matter if you have an assigned
 * editor vs not, you as the creator should be able to submit videos to either
 * your assigned editor or to Ripple editors"*. The plan arm is back, as POOL
 * eligibility. The gap stays closed, but by a STRONGER mechanism: the client
 * predicate no longer takes the assigned-editor FACT and hope to agree — it
 * takes the server's ANSWER.
 *
 *   canUseEditing(plan, hasAssignedEditor)  — SERVER authorization. An
 *       assigned editor OR a pool-eligible plan. PATCH /api/posts/[id]
 *       HAND_OFF.
 *   canSeeAutoEditingUi(canUseEditing, autoEditingEnabled)  — CLIENT
 *       visibility. THAT ANSWER, ANDed with the creator's own switch.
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

describe("canSeeAutoEditingUi — the eligibility answer plus one preference", () => {
  // RE-EXPRESSED from "is true exactly when an editor is assigned, and never
  // reads a plan". Reading a plan is no longer forbidden — it is REQUIRED, on
  // the server, which is the only place that reads one. What this case now
  // pins is the thing that keeps the client honest: the client still holds NO
  // rule of its own, it holds an ANSWER.
  it("is the server's answer, and never re-derives a rule from a plan", () => {
    expect(canSeeAutoEditingUi(true)).toBe(true);
    expect(canSeeAutoEditingUi(false)).toBe(false);
    // Arity is still 1 (the preference defaults): there is no plan argument to
    // accidentally start honouring on the client.
    expect(canSeeAutoEditingUi.length).toBe(1);
  });
});

describe("the UI rule is STRICTLY NARROWER than the server rule", () => {
  it("never admits anyone the server would refuse, for any plan", () => {
    for (const plan of PLANS) {
      for (const assigned of [true, false]) {
        const allowed = canUseEditing(plan, assigned);
        if (canSeeAutoEditingUi(allowed)) {
          expect(allowed).toBe(true);
        }
      }
    }
  });

  // ⚠️ THIS CASE HAS NOW BEEN INVERTED TWICE, BY TWO OWNER RULINGS.
  //   · originally: "a Pro-tier creator with NO assigned editor is the GAP
  //     between them" — `canUseEditing(plan, false) === true`, UI false;
  //   · 2026-08-21: "refused by BOTH — the gap is closed" — both false;
  //   · 2026-08-27: ADMITTED BY BOTH. The pool is their destination, and the
  //     client agrees because it reads the server's answer.
  // Kept rather than deleted: it is the single case that tracks what each
  // ruling actually did to a PRO creator with nobody assigned.
  it("a PRO creator with no assigned editor is ADMITTED by BOTH — the pool is their destination (2026-08-27)", () => {
    for (const plan of ["PRO", "MAX", "ADMIN"] as const) {
      const allowed = canUseEditing(plan, false);
      expect(allowed).toBe(true);
      expect(canSeeAutoEditingUi(allowed)).toBe(true);
      // The switch still overrides it — a preference, not an authorization.
      expect(canSeeAutoEditingUi(allowed, false)).toBe(false);
    }
  });

  it("the two rules differ ONLY on the creator's own auto-editing switch", () => {
    for (const plan of PLANS) {
      const allowed = canUseEditing(plan, true);
      expect(allowed).toBe(true);
      expect(canSeeAutoEditingUi(allowed, true)).toBe(true);
      // The one and only divergence: a preference, never an authorization.
      expect(canSeeAutoEditingUi(allowed, false)).toBe(false);
    }
  });

  // ⚠️ UNCHANGED BY 2026-08-27, AND THAT IS WHAT MAKES THE WIDENING SAFE.
  // FREE is not on the pool list, so it gained nothing.
  it("a FREE creator with no editor is refused by BOTH — nothing widened", () => {
    const allowed = canUseEditing("FREE", false);
    expect(allowed).toBe(false);
    expect(canSeeAutoEditingUi(allowed)).toBe(false);
  });

  it("an assigned editor unlocks both, regardless of plan", () => {
    for (const plan of PLANS) {
      const allowed = canUseEditing(plan, true);
      expect(allowed).toBe(true);
      expect(canSeeAutoEditingUi(allowed)).toBe(true);
    }
  });
});
