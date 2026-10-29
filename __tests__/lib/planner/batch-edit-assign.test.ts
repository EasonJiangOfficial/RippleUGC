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
const LIMIT_MESSAGE = "This month's edits are used. Buy a credit pack for more.";

function gate(over: Partial<BatchEditGate> = {}): BatchEditGate {
  return {
    planEligible: true,
    creditMetered: true,
    balanceCredits: 1000,
    requiredCredits: PER_EDIT,
    accountStatus: "ACTIVE",
    trialEditsRemaining: null,
    // 0 included edits left = every clip is over the month's limit and paid
    // (owner, 2026-10-23). The included-edit cases set it explicitly below.
    monthlyEditsRemaining: 0,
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
    expect(o.blocked?.reason).toBe("MONTHLY_EDIT_LIMIT");
    expect(o.shortfallCredits).toBe(10 * PER_EDIT - PER_EDIT);
    expect(o.totalCredits).toBe(10 * PER_EDIT);
    expect(o.blocked?.detail).toBe(LIMIT_MESSAGE);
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
    expect(o.blocked?.reason).toBe("MONTHLY_EDIT_LIMIT");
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

// ═══════════════════════════════════════════════════════════════════════════
// INCLUDED MONTHLY EDITS (owner, 2026-10-23): "Just offer editing services for
// Pro and Max. Don't offer any credits." Only the clips over the month's
// included edits cost credits, and an over-limit batch with too few credits is
// refused WHOLE, before any post is minted.
describe("included monthly edits price only the clips over the limit", () => {
  it("a batch inside the limit costs 0, blocks nothing on a 0 balance, and quotes nothing", () => {
    const o = offered(evaluateBatchEditAssign(gate({ monthlyEditsRemaining: 7, balanceCredits: 0 }), 5, true));
    expect(o.totalCredits).toBe(0);
    expect(o.shortfallCredits).toBe(0);
    expect(o.blocked).toBeNull();
    expect(batchEditCostNote(o)).toBeNull();
  });

  it("prices only the paid clips: 5 marked, 2 included left = 3 x 4", () => {
    const o = offered(evaluateBatchEditAssign(gate({ monthlyEditsRemaining: 2 }), 5, true));
    expect(o.totalCredits).toBe(3 * PER_EDIT);
    expect(batchEditCostNote(o)).toContain(`${3 * PER_EDIT} credits`);
  });

  it("refuses the whole batch when the credits do not cover the paid clips", () => {
    const o = offered(evaluateBatchEditAssign(gate({ monthlyEditsRemaining: 2, balanceCredits: 8 }), 5, true));
    expect(o.blocked).toEqual({ reason: "MONTHLY_EDIT_LIMIT", detail: LIMIT_MESSAGE });
    expect(o.shortfallCredits).toBe(3 * PER_EDIT - 8);
  });

  it("enough credits for the paid clips is not a shortfall", () => {
    const o = offered(evaluateBatchEditAssign(gate({ monthlyEditsRemaining: 2, balanceCredits: 12 }), 5, true));
    expect(o.blocked).toBeNull();
  });

  it("null (unlimited) and an unknown figure cost 0 and never block", () => {
    for (const monthlyEditsRemaining of [null, undefined]) {
      const o = offered(evaluateBatchEditAssign(gate({ monthlyEditsRemaining, balanceCredits: 0 }), 8, true));
      expect(o.totalCredits).toBe(0);
      expect(o.blocked).toBeNull();
      expect(batchEditCostNote(o)).toBeNull();
    }
  });

  // r1-NEW-1: paused is not unlimited. The toggle greys out with the reason,
  // no plan link, no price.
  it("a paused plan (limit 0) is not offered, says so, and asks for no upgrade", () => {
    const o = evaluateBatchEditAssign(
      gate({ editingPaused: true, monthlyEditsRemaining: null, balanceCredits: 0 }),
      3,
      true,
    );
    expect(o).toEqual({
      offered: false,
      reason: "EDITING_PAUSED",
      detail: "Editing is paused right now.",
      upgradeRequired: false,
    });
  });

  it("an ineligible plan is told editing comes with Pro and Max, in no credit words", () => {
    const o = evaluateBatchEditAssign(gate({ planEligible: false }), 3, true);
    expect(o).toMatchObject({ offered: false, reason: "PLAN_NOT_ELIGIBLE", detail: "Editing comes with Pro and Max.", upgradeRequired: true });
  });
});
