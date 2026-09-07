/**
 * BATCH → EDITORS: the pure rules behind "assigning vids for auto editing".
 *
 * Owner, 2026-08: *"is batch planning and uploading clips and assigning vids
 * for auto editing built"*.
 *
 * The property that matters most here is the one that costs real money: an edit
 * request DEBITS AT SUBMIT (unlike the premium rail, which stores intent and
 * charges later), so a batch that were priced with the single-request predicate
 * would take a creator's credits for the first few clips and refuse the rest.
 * Every assertion below is about the whole batch being priced, and refused,
 * as one thing.
 */
import { describe, it, expect } from "vitest";

import {
  MAX_BATCH_EDIT_ITEMS,
  batchEditCostNote,
  batchSummaryLine,
  evaluateBatchEditAssign,
  summarizeBatch,
  type BatchEditGate,
  type BatchOutcome,
} from "@/lib/planner/batch-plan";

/** 4 credits an edit — the rate-table figure the gate carries. */
const PER_EDIT = 4;

function gate(over: Partial<BatchEditGate> = {}): BatchEditGate {
  return {
    planEligible: true,
    creditMetered: true,
    balanceCredits: 1000,
    requiredCredits: PER_EDIT,
    accountStatus: "ACTIVE",
    trialEditsRemaining: null,
    ...over,
  };
}

function offered(o: ReturnType<typeof evaluateBatchEditAssign>) {
  if (!o.offered) throw new Error(`expected an offer, got ${o.reason}`);
  return o;
}

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ the batch is priced against the BATCH, never against one edit", () => {
  it("quotes N x per-edit as one total", () => {
    const o = offered(evaluateBatchEditAssign(gate(), 6, true));
    expect(o.perEditCredits).toBe(PER_EDIT);
    expect(o.editCount).toBe(6);
    expect(o.totalCredits).toBe(6 * PER_EDIT);
    expect(o.blocked).toBeNull();
  });

  it("⛳ REFUSES a balance that covers one edit but not the batch", () => {
    // THE BUG THIS FUNCTION EXISTS FOR. `evaluateEditRequestReadiness` would
    // pass this: 4 >= 4. The batch costs 40.
    const o = offered(
      evaluateBatchEditAssign(gate({ balanceCredits: PER_EDIT }), 10, true),
    );
    expect(o.blocked?.reason).toBe("INSUFFICIENT_CREDITS");
    expect(o.shortfallCredits).toBe(10 * PER_EDIT - PER_EDIT);
    // The creator is told the REAL total, not the per-item price.
    expect(o.blocked?.detail).toContain(`${10 * PER_EDIT} credits`);
  });

  it("an exactly-sufficient balance is not a shortfall", () => {
    const o = offered(
      evaluateBatchEditAssign(gate({ balanceCredits: 3 * PER_EDIT }), 3, true),
    );
    expect(o.blocked).toBeNull();
    expect(o.shortfallCredits).toBe(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ marking nothing changes nothing", () => {
  it("quotes zero, blocks nothing, and needs no reference link", () => {
    const o = offered(evaluateBatchEditAssign(gate({ balanceCredits: 0 }), 0, false));
    expect(o.totalCredits).toBe(0);
    expect(o.blocked).toBeNull();
  });

  it("renders NO credit sentence", () => {
    expect(batchEditCostNote(evaluateBatchEditAssign(gate(), 0, false))).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the gates that are not about money", () => {
  it("is not offered at all while the gate is unknown — fail closed", () => {
    const o = evaluateBatchEditAssign(null, 3, true);
    expect(o.offered).toBe(false);
    if (!o.offered) expect(o.reason).toBe("GATE_UNKNOWN");
  });

  it("is not offered on an ineligible plan, and quotes nothing (Q8)", () => {
    // A LITE creator must never see a credit word for a product they are not
    // metered on.
    const o = evaluateBatchEditAssign(gate({ planEligible: false }), 3, true);
    expect(o.offered).toBe(false);
    expect(batchEditCostNote(o)).toBeNull();
  });

  it("⛳ a FROZEN account outranks the balance — 'top up' would be wrong", () => {
    const o = offered(
      evaluateBatchEditAssign(gate({ accountStatus: "FROZEN", balanceCredits: 0 }), 2, true),
    );
    expect(o.blocked?.reason).toBe("ACCOUNT_FROZEN");
    expect(o.blocked?.detail).not.toMatch(/top up/i);
  });

  it("⛳ the trial's subsidised edits are counted against the WHOLE batch", () => {
    // Two left, five marked. Enforced one at a time inside createEditRequest,
    // this would succeed twice and fail three times — after charging.
    const o = offered(
      evaluateBatchEditAssign(gate({ trialEditsRemaining: 2 }), 5, true),
    );
    expect(o.blocked?.reason).toBe("TRIAL_EDIT_LIMIT");
    expect(o.blocked?.detail).toContain("2");
  });

  it("the trial cap is reported BEFORE credits — the upsell would not unblock", () => {
    const o = offered(
      evaluateBatchEditAssign(
        gate({ trialEditsRemaining: 0, balanceCredits: 0 }),
        3,
        true,
      ),
    );
    expect(o.blocked?.reason).toBe("TRIAL_EDIT_LIMIT");
  });

  it("a trial with room to spare does not block", () => {
    const o = offered(evaluateBatchEditAssign(gate({ trialEditsRemaining: 5 }), 5, true));
    expect(o.blocked).toBeNull();
  });

  it("bounds one batch's editor handoffs", () => {
    const o = offered(
      evaluateBatchEditAssign(gate(), MAX_BATCH_EDIT_ITEMS + 1, true),
    );
    expect(o.blocked?.reason).toBe("TOO_MANY_EDITS");
  });

  it("⛳ requires the ONE reference link (Q12.3 — the column is NOT NULL)", () => {
    const o = offered(evaluateBatchEditAssign(gate(), 3, false));
    expect(o.blocked?.reason).toBe("NO_REFERENCE_VIDEO");
  });

  it("a money blocker is never hidden behind the reference link", () => {
    const o = offered(
      evaluateBatchEditAssign(gate({ balanceCredits: 0 }), 3, false),
    );
    expect(o.blocked?.reason).toBe("INSUFFICIENT_CREDITS");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the quoted sentence", () => {
  it("names the total and says the money moves on commit", () => {
    const note = batchEditCostNote(evaluateBatchEditAssign(gate(), 3, true));
    expect(note).toContain(`${3 * PER_EDIT} credits`);
    // NOT "charged when each one goes out" — that is the premium rail's
    // wording, and it would be a lie about a debit that happens at submit.
    expect(note).toMatch(/charged when the batch commits/i);
  });

  it("says nothing when the SHORTFALL refusal already names the same total", () => {
    const note = batchEditCostNote(
      evaluateBatchEditAssign(gate({ balanceCredits: 0 }), 3, true),
    );
    expect(note).toBeNull();
  });

  it("⛳ still quotes the total when the blocker is not about money", () => {
    // "Paste a reference link" says nothing about price, and hiding the total
    // behind it deletes the answer to "what will fixing this cost me?".
    const note = batchEditCostNote(evaluateBatchEditAssign(gate(), 3, false));
    expect(note).toContain(`${3 * PER_EDIT} credits`);
  });

  it("says nothing on a plan outside the credit system", () => {
    const note = batchEditCostNote(
      evaluateBatchEditAssign(gate({ creditMetered: false }), 3, true),
    );
    expect(note).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the results model reports the editor handoff per row", () => {
  const planned = (ref: string, over: Partial<BatchOutcome> = {}): BatchOutcome =>
    ({ ref, status: "planned", postId: `post-${ref}`, ...over }) as BatchOutcome;

  it("counts what reached the editors and what did not", () => {
    const s = summarizeBatch([
      planned("a", { editRequestId: "er1" } as Partial<BatchOutcome>),
      planned("b", { editFailure: "Your trial's edits are used up." } as Partial<BatchOutcome>),
      planned("c"),
    ]);
    expect(s.planned).toBe(3);
    expect(s.editsCreated).toBe(1);
    expect(s.editsFailed).toBe(1);
  });

  it("⛳ a row whose edit failed is NOT a failed row — re-running would duplicate it", () => {
    const s = summarizeBatch([
      planned("b", { editFailure: "nope" } as Partial<BatchOutcome>),
    ]);
    expect(s.failed).toBe(0);
    expect(s.retryable).toBe(0);
  });

  it("appends the editor clause to the summary line", () => {
    const s = summarizeBatch([
      planned("a", { editRequestId: "er1" } as Partial<BatchOutcome>),
      planned("b", { editFailure: "nope" } as Partial<BatchOutcome>),
    ]);
    expect(batchSummaryLine(s)).toBe("All 2 planned. 1 sent to the editors, 1 couldn't be sent.");
  });

  it("⛳ a batch that marked nothing reads exactly as it always did", () => {
    const s = summarizeBatch([planned("a"), planned("b")]);
    expect(batchSummaryLine(s)).toBe("All 2 planned.");
  });
});
