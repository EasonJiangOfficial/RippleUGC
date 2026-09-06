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
import { describe, expect, it } from "vitest";
import { needsTrialDecision } from "@/lib/trial-gate";

/** The lane's editor row, one minute after the trial clock ran out. */
const lapsedEditor = {
  plan: "MAX" as const,
  trialEndsAt: new Date(Date.now() - 60_000),
  trialDecisionMade: false,
  stripeSubscriptionId: null,
};

describe("journey-03 — an editor's trial clock must not lock the editor workspace", () => {
  it("the account really is trial-gated (the input to TrialGate's redirect)", () => {
    expect(needsTrialDecision(lapsedEditor)).toBe(true);
  });

  it("FAILS: an APPROVED EDITOR is gated exactly like a lapsed creator", () => {
    // The same row, now carrying the fact that a person reviewed and approved
    // this account to edit. The gate ignores it — it reads the clock and the
    // subscription and nothing else — so /editor/jobs still redirects to
    // /pricing/decide and the editor cannot deliver a claimed job.
    const approvedEditor = { ...lapsedEditor, editorProfileApproved: true };
    expect(
      needsTrialDecision(approvedEditor),
      "an approved editor must not be walled out of the editor workspace by " +
        "a creator trial clock they never opted into",
    ).toBe(false);
  });
});
