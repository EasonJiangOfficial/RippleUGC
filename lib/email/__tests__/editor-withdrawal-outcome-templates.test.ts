/**
 * The three editor-facing templates added for withdrawal outcomes and editor
 * approval — pinned on COPY, because the copy IS the safety here.
 *
 * ═══ WHY THESE ASSERTIONS ARE NOT PEDANTRY ═════════════════════════════════
 * `EDITOR_PAYOUTS_ENABLED` is false. A withdrawal is a MANUAL, no-SLA,
 * hand-paid request (lib/editor/withdrawal.ts; components/editor/
 * EditorEarningsView.tsx lines 10-15). An editor who reads "processing" or
 * "on its way" will chase a payment that was never scheduled, and the person
 * they chase is the same owner who has to pay it by hand.
 *
 * And approval is NOT the last gate: `EDITOR_ONBOARDING_BLOCKS_CLAIMING` is
 * true (lib/editor/onboarding.ts:32), so `acceptEditTask` refuses the claim
 * CAS until PayPal and the tax form are done (lib/editor/pool.ts:270-279) —
 * and until the Discord link too, the moment the bot is configured. An email
 * telling a fresh editor to go claim a job would be wrong on the day it is
 * sent, not just later.
 */
import { describe, it, expect } from "vitest";
import {
  buildEditorApplicationApprovedEmail,
  buildEditorWithdrawalCancelledEmail,
  buildEditorWithdrawalSettledEmail,
} from "@/lib/email/editor-marketplace";

/** Every phrase that would imply an automated or scheduled payment. */
const AUTOMATION_LIES = [
  /processing/i,
  /on its way/i,
  /will arrive/i,
  /arriving/i,
  /in transit/i,
  /business day/i,
  /within \d/i,
  /automatically/i,
  /scheduled/i,
];

describe("the settled email — 'paid' means a human sent it", () => {
  const mail = buildEditorWithdrawalSettledEmail({
    editorName: "Sam Rivera",
    amountCents: 4250,
    earningsPath: "/editor/earnings",
  });

  it("states the amount and that it was paid BY HAND", () => {
    expect(mail.subject).toBe("Your withdrawal was paid");
    expect(mail.html).toContain("$42.50");
    expect(mail.html).toMatch(/by hand/i);
  });

  it("⛔ never implies an automated or scheduled payment", () => {
    for (const lie of AUTOMATION_LIES) {
      expect(mail.html).not.toMatch(lie);
    }
  });
});

describe("the cancelled email — the money came back, and it says why", () => {
  it("carries the reason the admin typed", () => {
    const mail = buildEditorWithdrawalCancelledEmail({
      editorName: "Sam",
      amountCents: 1500,
      cancelReason: "Duplicate request, already paid on 2026-08-01",
      earningsPath: "/editor/earnings",
    });
    expect(mail.subject).toBe("Your withdrawal was cancelled");
    expect(mail.html).toContain("$15.00");
    expect(mail.html).toContain("Duplicate request, already paid on 2026-08-01");
    // And says the money is theirs again, which is the fact they act on.
    expect(mail.html).toMatch(/available to withdraw again/i);
  });

  it("reads correctly with NO reason, rather than printing an empty block", () => {
    const mail = buildEditorWithdrawalCancelledEmail({
      editorName: null,
      amountCents: 1500,
      cancelReason: null,
      earningsPath: "/editor/earnings",
    });
    expect(mail.html).not.toMatch(/>\s*Reason\s*</);
    expect(mail.html).toMatch(/available to withdraw again/i);
  });

  it("escapes a reason, so the owner's free text cannot inject markup", () => {
    const mail = buildEditorWithdrawalCancelledEmail({
      editorName: "Sam",
      amountCents: 1500,
      cancelReason: '<script>alert("x")</script>',
      earningsPath: "/editor/earnings",
    });
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).toContain("&lt;script&gt;");
  });

  it("⛔ never implies a payment went out", () => {
    const mail = buildEditorWithdrawalCancelledEmail({
      editorName: "Sam",
      amountCents: 1500,
      cancelReason: "Wrong amount",
      earningsPath: "/editor/earnings",
    });
    for (const lie of AUTOMATION_LIES) {
      expect(mail.html).not.toMatch(lie);
    }
  });
});

describe("the approval email — approval is not the last gate", () => {
  const mail = buildEditorApplicationApprovedEmail({
    name: "Sam Rivera",
    marketplacePath: "/editor/marketplace",
    onboardingPath: "/editor/onboarding",
  });

  it("says they are approved", () => {
    expect(mail.subject).toBe("You're approved to edit on Ripple");
    expect(mail.html).toMatch(/approved editor/i);
  });

  it("⛔ does NOT tell them they can claim a job now — the claim CAS would refuse it", () => {
    expect(mail.html).not.toMatch(/right away/i);
    expect(mail.html).not.toMatch(/start claiming/i);
    expect(mail.html).not.toMatch(/claim (your first )?job now/i);
  });

  it("names the steps that actually stand between them and the pool", () => {
    expect(mail.html).toMatch(/paypal/i);
    expect(mail.html).toMatch(/tax form/i);
    // And the button goes to the setup, not to a pool that will refuse them.
    expect(mail.html).toContain("/editor/onboarding");
  });
});
