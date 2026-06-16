/**
 * Per-creator-per-cycle Stripe Connect payout status for the brand payments
 * roster chip. This is the MONEY-MOVEMENT lifecycle (Stripe Connect), distinct
 * from the manual-payment `PayoutStatus` in lib/payout-status.ts which tracks
 * the legacy Payment rows.
 *
 * The chip answers "where is this creator's money in the Connect pipeline?" and
 * is derived from three sources (plan §6):
 *   1. the creator's ConnectedPayoutAccount.status (are they onboarded + READY?)
 *   2. the cycle's PayCycleFunding.status (has the brand's ACH debit settled?)
 *   3. the creator's PayoutTransfer (has the platform→creator transfer run, and
 *      has Stripe paid it out to the creator's bank?)
 *
 * Precedence is deliberately money-forward: the chip shows the FURTHEST point a
 * creator's payout has reached, but never claims progress the upstream state
 * cannot support. A creator who is not READY is always "needs-onboarding" —
 * even mid-cycle — because no transfer can land without a ready account.
 */

/** Connect-account readiness as derived in lib/stripe/connect-account.ts. */
export type ConnectAccountStatus =
  | "NOT_STARTED"
  | "PENDING"
  | "RESTRICTED"
  | "READY"
  | "DISABLED";

/** PayCycleFunding.status (Prisma enum PayCycleFundingStatus). */
export type FundingStatus =
  | "PENDING"
  | "PAYMENT_PROCESSING"
  | "PAYMENT_SUCCEEDED"
  | "FUNDS_AVAILABLE"
  | "FAILED"
  | "DISPUTED"
  | "REFUNDED";

/** PayoutTransfer.transferStatus (Prisma enum PayoutTransferStatus). */
export type TransferStatus =
  | "PENDING"
  | "INELIGIBLE"
  | "PROCESSING"
  | "TRANSFERRED"
  | "FAILED"
  | "REVERSED";

/** PayoutTransfer.payoutStatus (Prisma enum PayoutBankStatus). */
export type PayoutBankStatus = "UNKNOWN" | "IN_TRANSIT" | "PAID" | "FAILED";

/**
 * The chip's display state. Ordered loosely by pipeline progress.
 *  - needs_onboarding: creator has no READY ConnectedPayoutAccount.
 *  - funding_pending:  ready creator, but the brand's ACH debit for the cycle
 *                      has not settled (no funding, or funding not yet
 *                      FUNDS_AVAILABLE).
 *  - funded:           funds available, transfer to this creator not sent yet.
 *  - transfer_sent:    platform→creator transfer succeeded; Stripe has not
 *                      confirmed the bank payout yet (TRANSFERRED ≠ paid).
 *  - paid_to_bank:     Stripe paid the creator's external bank (payoutStatus PAID).
 *  - failed:           the transfer or bank payout failed.
 */
export type PayoutChipStatus =
  | "needs_onboarding"
  | "funding_pending"
  | "funded"
  | "transfer_sent"
  | "paid_to_bank"
  | "failed";

export interface PayoutChipInput {
  /** The creator's ConnectedPayoutAccount.status, or null if none exists. */
  accountStatus: ConnectAccountStatus | null;
  /** The cycle's PayCycleFunding.status, or null if no batch exists yet. */
  fundingStatus: FundingStatus | null;
  /** This creator's PayoutTransfer.transferStatus, or null if no row. */
  transferStatus: TransferStatus | null;
  /** This creator's PayoutTransfer.payoutStatus, or null if no row. */
  payoutBankStatus: PayoutBankStatus | null;
}

function fundingIsAvailable(status: FundingStatus | null): boolean {
  return status === "FUNDS_AVAILABLE";
}

/**
 * Derive the roster chip status. Pure + total — every combination resolves to
 * exactly one chip.
 */
export function derivePayoutChipStatus(
  input: PayoutChipInput,
): PayoutChipStatus {
  const { accountStatus, fundingStatus, transferStatus, payoutBankStatus } =
    input;

  // Money-forward terminal states first: if the bank payout is confirmed, or a
  // transfer landed, that is the truth regardless of the account's CURRENT
  // status (a creator can go RESTRICTED after being paid).
  if (payoutBankStatus === "PAID") return "paid_to_bank";
  if (payoutBankStatus === "FAILED") return "failed";
  if (transferStatus === "FAILED" || transferStatus === "REVERSED") {
    return "failed";
  }
  // TRANSFERRED (platform→creator done) or PROCESSING / IN_TRANSIT to the bank
  // all read as "transfer sent, bank payout pending" — never "paid".
  if (
    transferStatus === "TRANSFERRED" ||
    transferStatus === "PROCESSING" ||
    payoutBankStatus === "IN_TRANSIT"
  ) {
    return "transfer_sent";
  }

  // No transfer movement yet — gate on onboarding, then funding.
  if (accountStatus !== "READY") return "needs_onboarding";
  if (fundingIsAvailable(fundingStatus)) return "funded";
  return "funding_pending";
}
