/**
 * Provenance for a HELD PayCycleMaturitySettlement — WHY a top-up is held,
 * recorded on the row at the moment it is held.
 *
 * ── THE PROBLEM ────────────────────────────────────────────────────────────
 * `evaluateMaturityWaveGate` already computes a precise reason
 * (`NO_ACCOUNT` | `FROZEN` | `INSUFFICIENT`, see MaturitySettlementGateResult
 * in lib/escrow/cycle-close.ts). `settleCycleMaturity` then wrote that reason
 * into a transient WARN alert and DISCARDED it, flipping the row to a bare
 * `status: "HELD"`. So a queue of holds could not be triaged from the rows at
 * all, and the three causes need three completely different responses:
 *
 *   INSUFFICIENT — the brand tops up their escrow balance and retries.
 *   FROZEN       — requires an OWNER UNFREEZE. Topping up does nothing; the
 *                  account is frozen by the negative-balance guard. The alert
 *                  text has always said this ("Requires owner unfreeze, not a
 *                  top-up") while the brand-facing UI told the brand to fund
 *                  their balance.
 *   NO_ACCOUNT   — the brand is escrow-enabled but has never deposited, so
 *                  there is no account to fund yet; onboarding, not a top-up.
 *
 * ── A NOTE ON THE "TWO SOURCES OF HELD" FRAMING ────────────────────────────
 * A hold is sometimes described as being either a brand's deliberate decision
 * or an automatic unfunded wave. In THIS codebase only the second exists:
 * `settleCycleMaturity` (lib/pay-cycle-service.ts) is the ONLY writer of
 * `status: "HELD"` on a maturity settlement, and it writes it exclusively when
 * the wave gate comes back HELD. A brand can only ever act OUT of a hold
 * ("Retry top-up"), never deliberately enter one — there is no UI, route, or
 * service function that does so. The three values below are therefore the
 * complete set of causes that exist today, and they are all machine-set.
 *
 * The column is nonetheless a plain nullable String rather than an enum,
 * exactly like `ApprovalRecord.decidedBy`, so that a future human-initiated
 * hold can add a sentinel without a migration or an enum widening. Callers
 * MUST treat an unrecognised value as unknown rather than assuming this list
 * is exhaustive forever.
 */

/** The machine-set causes that exist today — mirrors the `reason` field of
 * `MaturitySettlementGateResult`'s HELD arm. */
export const MATURITY_HELD_REASONS = ["NO_ACCOUNT", "FROZEN", "INSUFFICIENT"] as const;

export type MaturityHeldReason = (typeof MATURITY_HELD_REASONS)[number];

/**
 * How a hold's provenance should be presented. `kind: "unknown"` is a
 * FIRST-CLASS state, never a fallback to a real reason — see
 * {@link describeMaturityHeldReason}.
 */
export type MaturityHeldProvenance =
  | {
      kind: "known";
      reason: MaturityHeldReason;
      /** Short label for a table cell / badge. */
      label: string;
      /** What the reader should actually DO about it. */
      action: string;
      /** True when no amount of brand top-up can resolve it — the operator,
       * not the brand, owns the fix. */
      requiresOperator: boolean;
    }
  | {
      kind: "unknown";
      label: string;
      action: string;
      requiresOperator: boolean;
    };

/** Narrowing helper — an unrecognised string is NOT a reason. */
export function isMaturityHeldReason(value: unknown): value is MaturityHeldReason {
  return (
    typeof value === "string" && (MATURITY_HELD_REASONS as readonly string[]).includes(value)
  );
}

/**
 * Render a stored `heldReason` for humans.
 *
 * NULL, empty, and any UNRECOGNISED value all resolve to `kind: "unknown"`.
 * That is the whole point of this function: a row held before the column
 * existed carries no provenance, and inventing one is worse than admitting it.
 * Defaulting unknown to INSUFFICIENT — the most common cause, and the
 * tempting choice — would tell a brand to top up an account that is actually
 * FROZEN, which no amount of money will fix, and would hide the operator
 * action the row genuinely needs. Unknown must stay unknown and must be
 * legible AS unknown.
 */
export function describeMaturityHeldReason(
  heldReason: string | null | undefined,
): MaturityHeldProvenance {
  if (!isMaturityHeldReason(heldReason)) {
    return {
      kind: "unknown",
      label: "Held — reason not recorded",
      action:
        "This hold predates provenance tracking, so why it was held was never saved. " +
        "Check the escrow account's balance and status before retrying.",
      // Deliberately FALSE: unknown is not evidence that an operator is
      // needed, and claiming otherwise would invent the very certainty this
      // state exists to deny. It is also not evidence that a top-up suffices.
      requiresOperator: false,
    };
  }

  switch (heldReason) {
    case "INSUFFICIENT":
      return {
        kind: "known",
        reason: "INSUFFICIENT",
        label: "Not enough escrow",
        action: "Fund your balance and retry the top-up.",
        requiresOperator: false,
      };
    case "FROZEN":
      return {
        kind: "known",
        reason: "FROZEN",
        label: "Escrow account frozen",
        action:
          "This account is frozen, so adding funds will not release it — it needs an owner unfreeze.",
        requiresOperator: true,
      };
    case "NO_ACCOUNT":
      return {
        kind: "known",
        reason: "NO_ACCOUNT",
        label: "No escrow account",
        action:
          "This brand is escrow-enabled but has no escrow account yet — complete escrow setup and deposit before retrying.",
        requiresOperator: true,
      };
  }
}
