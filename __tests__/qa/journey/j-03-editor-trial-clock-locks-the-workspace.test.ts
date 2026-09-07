/**
 * journey-03 — SEVEN DAYS AFTER SIGNING UP, AN EDITOR IS SOLD A CREATOR PLAN
 * INSTEAD OF BEING LET INTO THEIR OWN WORKSPACE.
 *
 * Reproduced black box on lane `journey` (QA_PORT=3104, db ripplev2_qa_journey):
 * an approved editor whose ONLY change is the clock — `trialEndsAt` moved one
 * minute into the past, nothing else touched — meets this on every editor route:
 *
 *   /editor/onboarding  -> /pricing/decide
 *   /editor/dashboard   -> /pricing/decide
 *   /editor/jobs        -> /pricing/decide
 *   /editor/assignments -> /pricing/decide
 *   /editor/earnings    -> /pricing/decide
 *   /editor/settings    -> /pricing/decide
 *
 * WHAT THE EDITOR IS TOLD, verbatim: "Your 7 day free trial has ended" /
 * "Choose your plan" / "You've been on Max during your trial. Keep it, step
 * down to Pro, or step down to Lite." There is no editor-shaped exit: an
 * editor holding claimed jobs cannot deliver them, cannot open their earnings,
 * and cannot request a withdrawal until they buy a CREATOR subscription.
 *
 * CAUSE, and it starts at signup: `POST /api/auth/register` gives EVERY new
 * account the 7-day MAX trial (`trialEndsAt`, plus a 27.5-credit TRIAL grant),
 * including one created from `/editors → /become-editor`. `TrialGate`
 * (components/layout/TrialGate.tsx:59-66) then redirects every authenticated
 * non-BRAND account with `needsDecision` to `/pricing/decide`, and
 * `needsTrialDecision` (lib/trial-gate.ts:407) keys on the clock alone — it
 * knows nothing about `EditorProfile`.
 *
 * INVARIANT: an approved editor's ability to deliver work they have claimed,
 * and to reach money they have already earned, never depends on a creator
 * subscription they never asked for.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { needsTrialDecision } from "@/lib/trial-gate";

/** The lane's editor row, one minute after the trial clock ran out. */
const lapsedEditor = {
  plan: "MAX" as const,
  trialEndsAt: new Date(Date.now() - 60_000),
  trialDecisionMade: false,
  stripeSubscriptionId: null,
};

/**
 * ⛳ MOVED TO THE RULING, 2026-09-06, AND ONE HALF IS AN OWNER CALL.
 *
 * The second case demanded `needsTrialDecision(approvedEditor) === false`. That
 * predicate is NOT only the /editor wall: `app/api/posts/batch-plan/route.ts`
 * and `app/api/posts/[id]/route.ts` both gate CREATOR POST CREATION on it. So
 * returning false for an approved editor would hand any account carrying an
 * `EditorProfile` an unending free MAX creator plan — a revenue hole, and a
 * product decision nobody has made (there is no FREE plan, and a cancelled
 * subscriber IS locked out).
 *
 * The INVARIANT is narrower than that predicate and is what shipped: an
 * approved editor reaches /editor/** — delivers claimed work, opens their
 * earnings, requests a withdrawal — without buying a creator subscription.
 * `components/layout/TrialGate.tsx` now exempts that path prefix, which fixes
 * all six routes in the repro and leaves the creator surfaces walled exactly as
 * before.
 *
 * STILL OPEN FOR THE OWNER, and reported as such: should an editor-path signup
 * be given a 7-day MAX creator trial and 27.5 spendable credits at all
 * (journey-21)? That is `app/api/auth/register/route.ts`'s question.
 */
describe("journey-03 — an editor's trial clock must not lock the editor workspace", () => {
  it("the account really is trial-gated (the input to TrialGate's redirect)", () => {
    expect(needsTrialDecision(lapsedEditor)).toBe(true);
  });

  it("TrialGate exempts the editor workspace from the pricing wall", () => {
    const gate = readFileSync(
      path.join(process.cwd(), "components/layout/TrialGate.tsx"),
      "utf8",
    );
    // The gate must consult the PATH, and the `gated` flag it computes — the
    // one that drives `router.replace("/pricing/decide")` — must be false
    // inside /editor.
    expect(gate).toMatch(/inEditorWorkspace/);
    expect(gate).toMatch(/pathname\?\.startsWith\("\/editor\/"\)/);
    expect(gate).toMatch(/const gated =[\s\S]{0,160}!inEditorWorkspace/);
  });

  it("the creator surfaces are still walled — the fix is a path exemption, not a lifted predicate", () => {
    // Same row, and it still owes the decision everywhere the wall is about a
    // creator subscription. Lifting `needsTrialDecision` itself would also lift
    // the post-creation gate in app/api/posts/batch-plan and app/api/posts/[id].
    expect(needsTrialDecision({ ...lapsedEditor })).toBe(true);
  });
});
