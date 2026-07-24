/**
 * Escrow epic (U5) — brand Balance UI contract types + money formatting.
 *
 * These mirror the route contracts the spec defines (RIPPLE-ESCROW-PAYMENTS-
 * SPEC.md §4.1/§4.2) rather than any live server code — U2 (deposit
 * lifecycle) had not landed its API routes at build time, so this file IS
 * the contract this unit builds against. If U2's real response shapes drift
 * from these, the integrator reconciles the two (see PR description).
 *
 * One deliberate extension beyond the literal spec text: `EscrowSummary`
 * carries an optional `heldCycles` array. The spec describes a "Holds
 * banner: any HELD cycle -> ... CTA" on the Balance page (§4.2) but does not
 * pin down which endpoint supplies the shortfall amount. Nesting it in the
 * summary GET (rather than coupling this page to the payments-page pay-cycle
 * list contract) keeps this unit's only network dependency to
 * `/api/brand/escrow*`. Flagged for U3/integrator confirmation.
 */

export type EscrowAccountStatus = "ACTIVE" | "FROZEN";

export type EscrowEntryType =
  | "DEPOSIT"
  | "DEPOSIT_FEE"
  | "PAYOUT"
  | "PAYOUT_FEE"
  | "REFUND_TO_BRAND"
  | "ADJUSTMENT";

export type EscrowDepositMethod = "ACH_DEBIT" | "CARD";

export type EscrowDepositStatus =
  | "CREATED"
  | "PROCESSING"
  | "PENDING_SETTLEMENT"
  | "SUCCEEDED"
  | "FAILED"
  | "REVERSED";

/** A cycle held open because escrow couldn't cover it at close (spec §3.3). */
export interface EscrowHeldCycle {
  payCycleId: string;
  campaignName: string;
  /** How much more the brand needs to deposit to unblock this cycle's close. */
  shortfallCents: number;
  periodEnd: string; // ISO
}

/** GET /api/brand/escrow */
export interface EscrowSummary {
  availableCents: number;
  pendingCents: number;
  reservedCents: number;
  currency: string;
  status: EscrowAccountStatus;
  lifetimeDepositedCents: number;
  lifetimePaidOutCents: number;
  heldCycles: EscrowHeldCycle[];
}

/** One row from GET /api/brand/escrow/ledger?cursor= */
export interface EscrowLedgerEntryRow {
  id: string;
  type: EscrowEntryType;
  /** Signed cents — credits > 0, debits < 0 (spec §2.2). */
  amountCents: number;
  balanceAfterCents: number;
  currency: string;
  memo: string | null;
  refType: string | null;
  refId: string | null;
  createdAt: string; // ISO
}

export interface EscrowLedgerPage {
  entries: EscrowLedgerEntryRow[];
  nextCursor: string | null;
}

/** POST /api/brand/escrow/deposit/preview response. */
export interface EscrowDepositPreview {
  grossCents: number;
  feeCents: number;
  netCreditedCents: number;
}

/** PUT /api/brand/escrow/auto-topup body/response (spec D5 — opt-in, off by default). */
export interface EscrowAutoTopupConfig {
  enabled: boolean;
  thresholdCents: number | null;
  topUpToCents: number | null;
}

export function formatCents(cents: number, currency: string = "USD"): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

/** Signed variant for ledger rows — a leading "+" on credits. */
export function formatSignedCents(cents: number, currency: string = "USD"): string {
  const formatted = formatCents(Math.abs(cents), currency);
  return cents > 0 ? `+${formatted}` : cents < 0 ? `-${formatted}` : formatted;
}

export const ESCROW_ENTRY_TYPE_LABEL: Record<EscrowEntryType, string> = {
  DEPOSIT: "Deposit",
  DEPOSIT_FEE: "Deposit fee",
  PAYOUT: "Creator payout",
  PAYOUT_FEE: "Payout fee",
  REFUND_TO_BRAND: "Refund to you",
  ADJUSTMENT: "Adjustment",
};

/** Minimum deposit (spec D6): max($50, next-cycle estimate). Callers pass the
 *  estimate when known; this just applies the floor. */
export function minimumDepositCents(nextCycleEstimateCents: number = 0): number {
  return Math.max(5000, nextCycleEstimateCents);
}
