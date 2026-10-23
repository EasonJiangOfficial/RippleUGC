/**
 * Hyper Credits — plan pile vs purchased pile.
 *
 * ⚠️ 2026-09-18, SECOND Q2 REVERSAL. Unused PLAN credits expire at the end of
 * each billing cycle. Purchased packs (TOPUP) and the trial grant (TRIAL) stay.
 * Existing live balances are grandfathered as purchased (`planBalanceCredits`
 * defaults to 0), so the rollover we already promised is not clawed back.
 *
 * Spend is plan-first, then packs. A refund restores packs first (LIFO vs that
 * spend order) so a partial refund of a mixed spend does not turn leftover
 * purchased credits into expiring plan credits.
 *
 * `CreditAccount.planBalanceCredits` is a CACHE of the leftover plan pile.
 * `CreditLedgerEntry.planAmountCredits` is the signed slice of that entry that
 * moved the plan pile. The total `balanceCredits` invariant is unchanged:
 *     balanceCredits = Σ CreditLedgerEntry.amountCredits
 */
import type { CreditEntryType } from "@prisma/client";

/** Cycle allotment and mid-cycle upgrade top-up. Nothing else feeds the plan pile. */
export const PLAN_GRANT_REF_TYPES = new Set(["CYCLE", "PLAN_UPGRADE"]);

export function resolvePlanAmountCredits(input: {
  type: CreditEntryType;
  signedAmountCredits: number;
  planBalanceCredits: number;
  refType: string | null;
  explicitPlanAmountCredits?: number | null;
}): number {
  switch (input.type) {
    case "GRANT":
      return input.refType && PLAN_GRANT_REF_TYPES.has(input.refType)
        ? input.signedAmountCredits
        : 0;
    case "DEBIT": {
      const take = Math.min(input.planBalanceCredits, -input.signedAmountCredits);
      return -take;
    }
    case "EXPIRY":
      // Automatic unused-plan expiry and the operator full-wipe both land here.
      // Only the leftover PLAN pile moves; packs are in the total amount, not
      // this slice. Operator wipe of 100 with plan 40 writes planAmount -40.
      return -Math.min(input.planBalanceCredits, -input.signedAmountCredits);
    case "REFUND":
      return input.explicitPlanAmountCredits ?? 0;
    case "TOPUP":
    case "ADJUSTMENT":
      return 0;
    default: {
      const _never: never = input.type;
      return _never;
    }
  }
}

/**
 * Next cached plan leftover. Always clamped to `[0, newBalance]` so an
 * operator ADJUSTMENT cannot leave planBalance > balance.
 */
export function nextPlanBalanceCredits(
  planBalanceCredits: number,
  planAmountCredits: number,
  newBalanceCredits: number,
): number {
  const raw = planBalanceCredits + planAmountCredits;
  if (raw < 0) return 0;
  if (raw > newBalanceCredits) return newBalanceCredits;
  return raw;
}

/**
 * How many of a refund go back onto the plan pile.
 *
 * Spend ate plan first. Undo is LIFO: restore purchased leftover first, then
 * plan. A 10-credit mixed debit (4 plan + 6 pack) refunded 3 therefore
 * restores 0 plan — the 3 come from the pack slice.
 */
export function refundPlanAmountCredits(input: {
  requestedCredits: number;
  refundableCredits: number;
  planRefundableCredits: number;
}): number {
  const packRefundable = Math.max(0, input.refundableCredits - input.planRefundableCredits);
  const restorePack = Math.min(input.requestedCredits, packRefundable);
  return input.requestedCredits - restorePack;
}
