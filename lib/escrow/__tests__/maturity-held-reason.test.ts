/**
 * HELD provenance on PayCycleMaturitySettlement.
 *
 * The behaviour under test is mostly a NEGATIVE one: an unknown reason must
 * stay unknown. The tempting bug — defaulting a null `heldReason` to
 * INSUFFICIENT, the most common cause — would tell a brand to fund a balance
 * when the account is actually FROZEN and no deposit can release it.
 */
import { describe, it, expect } from "vitest";
import {
  describeMaturityHeldReason,
  isMaturityHeldReason,
  MATURITY_HELD_REASONS,
} from "@/lib/escrow/maturity-held-reason";

describe("describeMaturityHeldReason", () => {
  it("distinguishes a FROZEN hold from an unfunded one", () => {
    const frozen = describeMaturityHeldReason("FROZEN");
    const insufficient = describeMaturityHeldReason("INSUFFICIENT");

    // The whole point of the column: these two must not read alike.
    expect(frozen.kind).toBe("known");
    expect(insufficient.kind).toBe("known");
    expect(frozen.label).not.toBe(insufficient.label);
    expect(frozen.action).not.toBe(insufficient.action);

    // FROZEN is an operator problem; a top-up cannot fix it.
    expect(frozen.requiresOperator).toBe(true);
    expect(frozen.action).toMatch(/unfreeze/i);
    expect(frozen.action).not.toMatch(/fund your balance/i);

    // INSUFFICIENT is the brand's to fix.
    expect(insufficient.requiresOperator).toBe(false);
    expect(insufficient.action).toMatch(/fund/i);
  });

  it("distinguishes NO_ACCOUNT from both", () => {
    const noAccount = describeMaturityHeldReason("NO_ACCOUNT");
    expect(noAccount.kind).toBe("known");
    expect(noAccount.label).not.toBe(describeMaturityHeldReason("INSUFFICIENT").label);
    expect(noAccount.label).not.toBe(describeMaturityHeldReason("FROZEN").label);
  });

  it("every declared reason renders as known, with a distinct label", () => {
    const labels = MATURITY_HELD_REASONS.map((r) => {
      const d = describeMaturityHeldReason(r);
      expect(d.kind).toBe("known");
      return d.label;
    });
    expect(new Set(labels).size).toBe(MATURITY_HELD_REASONS.length);
  });

  // ── the load-bearing negative cases ───────────────────────────────────────
  it.each([null, undefined, "", "SOMETHING_ELSE", "insufficient"])(
    "renders %p as UNKNOWN rather than defaulting to a real reason",
    (value) => {
      const d = describeMaturityHeldReason(value as string | null | undefined);
      expect(d.kind).toBe("unknown");
      // It must not silently adopt either concrete cause's guidance.
      expect(d.label).not.toBe(describeMaturityHeldReason("INSUFFICIENT").label);
      expect(d.label).not.toBe(describeMaturityHeldReason("FROZEN").label);
      expect(d.action).not.toMatch(/^Fund your balance and retry/i);
      expect(d.action).not.toMatch(/unfreeze/i);
    },
  );

  it("an unknown hold is legible AS unknown, not blank", () => {
    const d = describeMaturityHeldReason(null);
    expect(d.label.length).toBeGreaterThan(0);
    expect(d.label).toMatch(/not recorded|unknown/i);
    expect(d.action.length).toBeGreaterThan(0);
  });

  it("does not claim an unknown hold needs an operator", () => {
    // Unknown is an absence of evidence in BOTH directions — asserting
    // requiresOperator would invent certainty this state exists to deny.
    expect(describeMaturityHeldReason(null).requiresOperator).toBe(false);
  });
});

describe("isMaturityHeldReason", () => {
  it("accepts exactly the declared reasons", () => {
    for (const r of MATURITY_HELD_REASONS) expect(isMaturityHeldReason(r)).toBe(true);
  });

  it.each([null, undefined, "", "FROZEN ", "frozen", 0, {}, []])(
    "rejects %p",
    (value) => {
      expect(isMaturityHeldReason(value)).toBe(false);
    },
  );
});
