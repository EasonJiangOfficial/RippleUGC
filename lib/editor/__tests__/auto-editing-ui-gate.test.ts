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

/**
 * The plans the /editing surface is INCLUDED on (owner, 2026-09-04: *"Editing
 * is only included in the Pro and Max plans."*; ADMIN runs the marketplace).
 * `PLANS` above stays the full population for the cases that assert what is
 * REFUSED; this is the population for the cases that assert what is ADMITTED.
 */
const EDITING_PLANS: ReadonlyArray<Plan> = ["PRO", "MAX", "ADMIN"];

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

  // ⚠️ NARROWED FROM `PLANS` TO THE EDITING PLANS (owner, 2026-09-04:
  // *"Editing is only included in the Pro and Max plans."*). The property is
  // unchanged and is the point of the case — server and client differ on ONE
  // thing, the switch. What changed is the population it can be asserted over:
  // `canUseEditing("FREE", true)` is now false (editing-intake-01), so a loop
  // that includes FREE would be asserting the plan floor, not the divergence.
  // FREE's own refusal is asserted two cases below.
  it("the two rules differ ONLY on the creator's own auto-editing switch", () => {
    for (const plan of EDITING_PLANS) {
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

  // ⚠️ WAS "an assigned editor unlocks both, REGARDLESS OF PLAN". That
  // sentence is dead: owner, 2026-09-04, *"Editing is only included in the Pro
  // and Max plans"* put a plan FLOOR under both arms, which is what
  // editing-intake-01 measured (a LITE creator locked out of /editing and
  // admitted by the HAND_OFF API). MOVED, not deleted — the assignment arm is
  // still asserted to unlock BOTH rules, and the plans it does not unlock are
  // now asserted beside it rather than left unstated.
  // ⬅️ SUPERSEDED AGAIN 2026-10-21. Owner: *"keep everythign about editors the
  // same only availbe on max and pro plan unless assigned an editor"* — the
  // assignment is the exception to the plan floor, so it unlocks both rules on
  // EVERY plan, LITE and FREE included. The Ripple editor pool stays PRO / MAX
  // only (lib/editor/__tests__/editing-access-pool-plans.test.ts).
  it("an assigned editor unlocks both — on every plan, LITE and FREE included", () => {
    for (const plan of [...EDITING_PLANS, "FREE", "LITE"] as const) {
      const allowed = canUseEditing(plan, true);
      expect(allowed).toBe(true);
      expect(canSeeAutoEditingUi(allowed)).toBe(true);
    }
  });
});
