/**
 * Stripe Connect client for creator payouts (pay-cycle payouts).
 *
 * Scope of THIS module (Phase 1 — see docs/plans/stripe-connect-payouts.md):
 * the typed Stripe Connect primitives + pure helpers, gated behind the
 * DB-backed admin toggle `SiteSettings.stripeConnectEnabled` (read FRESH here).
 * No money moves while the toggle is OFF; it defaults ON now that the platform
 * Connect profile is live in the Stripe dashboard.
 *
 * Money-flow model (marketplace): brand bank --(ACH debit)--> platform balance
 * --(transfers.create)--> creator Express account --(payout)--> creator bank.
 * This module owns the creator-Express + transfer half; brand ACH funding is a
 * later phase.
 */
import type Stripe from "stripe";
import { getStripe } from "@/lib/stripe";
// Merge (go-live × cross-border): the master kill-switch is now the DB-backed admin
// toggle `getStripeConnectEnabled` (this branch's migration off the static
// `STRIPE_CONNECT_ENABLED` feature flag), and #835's cross-border payouts add the
// supported-country allowlist. Both are kept.
import { getStripeConnectEnabled } from "@/lib/site-settings";
import {
  isSupportedPayoutCountry,
  type SupportedPayoutCountry,
} from "@/lib/stripe/supported-countries";

/** Derived onboarding status of a creator's Express account. */
export type ConnectOnboardingStatus =
  | "not_started"
  | "pending"
  | "restricted"
  | "ready";

export interface ConnectAccountState {
  /** Stripe can pay this account out to its bank. */
  payoutsEnabled: boolean;
  /** The `transfers` capability is fully active (we can transfer to it). */
  transfersActive: boolean;
  /** The creator finished the hosted KYC form. */
  detailsSubmitted: boolean;
  /** Why Stripe disabled the account, if any (requirements gap, rejection). */
  disabledReason: string | null;
  status: ConnectOnboardingStatus;
}

/**
 * The fields of a Stripe Account we read to derive status. Structural (not the
 * SDK's Account type) so this stays decoupled from the pinned API version.
 */
export interface AccountStatusFields {
  payouts_enabled?: boolean | null;
  details_submitted?: boolean | null;
  capabilities?: { transfers?: string | null } | null;
  requirements?: { disabled_reason?: string | null } | null;
}

/**
 * Pure: derive the creator's onboarding status from a Stripe Account.
 *
 * READY requires BOTH `payouts_enabled` and an ACTIVE `transfers` capability —
 * either alone is insufficient to safely send a transfer that will actually
 * pay out. A present `disabled_reason` means Stripe blocked the account
 * (RESTRICTED) even if some fields look complete. Used by the status endpoint
 * AND the account.updated webhook so the DB mirror and the live account never
 * disagree.
 */
export function deriveConnectStatus(
  a: AccountStatusFields,
): ConnectAccountState {
  const payoutsEnabled = a.payouts_enabled === true;
  const transfersActive = a.capabilities?.transfers === "active";
  const detailsSubmitted = a.details_submitted === true;
  const disabledReason = a.requirements?.disabled_reason ?? null;

  let status: ConnectOnboardingStatus;
  if (payoutsEnabled && transfersActive) {
    status = "ready";
  } else if (disabledReason) {
    status = "restricted";
  } else if (detailsSubmitted) {
    status = "pending"; // submitted, Stripe still verifying
  } else {
    status = "not_started";
  }

  return {
    payoutsEnabled,
    transfersActive,
    detailsSubmitted,
    disabledReason,
    status,
  };
}

/** True only when a creator can actually receive a transfer right now. */
export function canReceiveTransfer(state: ConnectAccountState): boolean {
  return state.status === "ready";
}

/**
 * Idempotency key for ONE creator's payout in ONE cycle. Passed as the Stripe
 * Idempotency-Key AND stored on PayoutTransfer.idempotencyKey (unique), so a
 * re-close, a retry, or a webhook replay can never pay a creator twice.
 */
export function transferIdempotencyKey(
  payCycleId: string,
  creatorUserId: string,
): string {
  return `payout:${payCycleId}:${creatorUserId}`;
}

/** Idempotency key for ONE brand-funding debit of ONE cycle (no double-debit). */
export function fundingIdempotencyKey(payCycleId: string): string {
  return `funding:${payCycleId}`;
}

/** Shared transfer_group so a cycle's funding charge + transfers reconcile. */
export function cycleTransferGroup(payCycleId: string): string {
  return `paycycle_${payCycleId}`;
}

// ─── Stripe calls (live only when the admin toggle is ON) ────────────────────

/**
 * Money-path guard. Reads the DB-backed toggle FRESH (bypassing the 30 s cache)
 * so that flipping Stripe Connect OFF in admin halts every Stripe call — a
 * transfer, an Express-account create, an account link — within one operation,
 * not up to 30 s later.
 */
async function assertEnabled(): Promise<void> {
  if (!(await getStripeConnectEnabled({ fresh: true }))) {
    throw new Error(
      "Stripe Connect is disabled (SiteSettings.stripeConnectEnabled).",
    );
  }
}

/**
 * Create a creator Express connected account requesting the `transfers`
 * capability. The creator completes KYC via {@link createAccountLink}.
 *
 * CROSS-BORDER PAYOUTS: `country` may be any code in
 * {@link ../stripe/supported-countries#SUPPORTED_PAYOUT_COUNTRIES} (US, UK, EEA,
 * Canada, Switzerland), validated at the API boundary. A non-US country here uses
 * the SAME call shape — Express + `transfers` capability, DEFAULT (full) service
 * agreement. Per docs.stripe.com/connect/cross-border-payouts, cross-border
 * payouts must NOT set `tos_acceptance.service_agreement="recipient"` (that is the
 * separate Global Payouts product), so nothing extra is set for non-US accounts.
 * The transfer stays USD ({@link createTransfer}); Stripe applies any conversion
 * to the creator's local currency itself. Per docs.stripe.com/connect/currencies
 * the FX may occur on the transfer (differing balance currencies) or at the bank
 * payout — we do not assume a single fixed conversion step.
 */
export async function createExpressAccount(params: {
  email?: string;
  country?: SupportedPayoutCountry;
  metadata?: Record<string, string>;
  idempotencyKey?: string;
}): Promise<Stripe.Account> {
  await assertEnabled();
  // Defense-in-depth (#835 cross-border): the type already constrains `country`,
  // but a JS caller or an `as any` cast could still smuggle an unsupported/region
  // string past the route boundary. Never open an account outside the allowlist.
  if (params.country !== undefined && !isSupportedPayoutCountry(params.country)) {
    throw new Error(`Unsupported payout country: ${params.country}`);
  }
  const accountParams: Stripe.AccountCreateParams = {
    type: "express",
    country: params.country ?? "US",
    ...(params.email ? { email: params.email } : {}),
    capabilities: { transfers: { requested: true } },
    ...(params.metadata ? { metadata: params.metadata } : {}),
  };
  if (!params.idempotencyKey) {
    return getStripe().accounts.create(accountParams);
  }
  return getStripe().accounts.create(accountParams, {
    idempotencyKey: params.idempotencyKey,
  });
}

/**
 * Hosted onboarding link for an Express account. Single-use — `refresh_url`
 * regenerates it if expired/reused; `return_url` is hit when the creator
 * finishes (NOT a guarantee everything passed — reconcile via the account).
 * NEVER email this link; serve it only inside the authenticated app.
 */
export async function createAccountLink(
  accountId: string,
  urls: { refreshUrl: string; returnUrl: string },
): Promise<Stripe.AccountLink> {
  await assertEnabled();
  return getStripe().accountLinks.create({
    account: accountId,
    refresh_url: urls.refreshUrl,
    return_url: urls.returnUrl,
    type: "account_onboarding",
  });
}

/** Fetch + derive a connected account's current status. */
export async function getAccountState(
  accountId: string,
): Promise<ConnectAccountState> {
  await assertEnabled();
  const account = await getStripe().accounts.retrieve(accountId);
  return deriveConnectStatus(account as AccountStatusFields);
}

/**
 * Transfer from the platform balance to a creator's connected account.
 * Idempotent via `idempotencyKey` — a retry with the same key returns the same
 * transfer instead of creating a second one.
 */
export async function createTransfer(params: {
  amountCents: number;
  destinationAccountId: string;
  idempotencyKey: string;
  transferGroup?: string;
  metadata?: Record<string, string>;
}): Promise<Stripe.Transfer> {
  await assertEnabled();
  if (!Number.isInteger(params.amountCents) || params.amountCents <= 0) {
    throw new Error(`Invalid transfer amount: ${params.amountCents}`);
  }
  return getStripe().transfers.create(
    {
      amount: params.amountCents,
      currency: "usd",
      destination: params.destinationAccountId,
      ...(params.transferGroup ? { transfer_group: params.transferGroup } : {}),
      ...(params.metadata ? { metadata: params.metadata } : {}),
    },
    { idempotencyKey: params.idempotencyKey },
  );
}
