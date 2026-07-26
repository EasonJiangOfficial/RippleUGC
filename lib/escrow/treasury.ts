/**
 * Escrow epic (U4) — RIPPLE'S OWN physical balance checks, one per rail.
 *
 * The disbursement router (lib/escrow/disburse.ts) must never send a leg's
 * payouts unless RIPPLE'S OWN cash on that specific rail can actually cover
 * the leg's total — the escrow LEDGER can say a brand is funded while the
 * physical cash sits split (and possibly short) across Ripple's Stripe /
 * Wise / PayPal accounts (spec §5, the "treasury mismatch" this unit
 * exists to catch). Every check here is READ-ONLY, NEVER throws, and
 * returns the same shaped `PhysicalBalanceCheck` so the router's
 * HOLD + CRITICAL-alert logic is rail-agnostic.
 *
 * These check RIPPLE'S credentials (env-configured, lib/payout/
 * platform-credentials.ts) — never a brand's own PaymentIntegration. That
 * brand-scoped balance path (lib/payout/wise-payouts.ts
 * `getWiseAvailableBalance`) is untouched and irrelevant here.
 */
import { getStripe } from "@/lib/stripe";
import { wiseGetBalances, sumAvailableBalance } from "@/lib/payout/wise-client";
import {
  paypalGetBalances,
  selectAvailableBalanceCents,
} from "@/lib/payout/paypal-client";
import {
  getPlatformWiseCredentials,
  getPlatformPayPalCredentials,
  getPlatformPayPalMode,
} from "@/lib/payout/platform-credentials";

export type PhysicalBalanceCheck =
  | { ok: true; availableCents: number }
  | {
      ok: false;
      /**
       * NOT_CONFIGURED — the platform env credentials for this rail are
       *   absent (spec: "Rail not configured → clean HELD state, never a
       *   crash").
       * SHORT — credentials are fine, the balance was read successfully,
       *   and it is less than the leg's required total.
       * UNVERIFIABLE — credentials are configured and accepted, but the
       *   provider gives this app no permission to read the real-time
       *   balance (PayPal: the REST app lacks the Transaction Search
       *   feature — see the PayPal doc comment below). STRUCTURAL, not
       *   transient: retrying never helps until an admin grants it. Treated
       *   identically to SHORT by the router: fail closed, never guess.
       * PROVIDER_ERROR — credentials are configured but the live balance
       *   call itself failed (network/auth/parse). Also fail closed.
       */
      reason: "NOT_CONFIGURED" | "SHORT" | "UNVERIFIABLE" | "PROVIDER_ERROR";
      availableCents: number | null;
      error?: string;
    };

/**
 * Ripple's own Stripe platform balance (the SAME Stripe account
 * `getStripe()` always talks to — there is no "brand's Stripe account"; the
 * Connect rail has always transferred out of Ripple's platform balance, see
 * spec §1.1/§1.2). No credential repoint is needed for Connect — only this
 * balance pre-check is new.
 */
export async function checkPlatformStripeBalance(
  requiredCents: number,
): Promise<PhysicalBalanceCheck> {
  if (!Number.isInteger(requiredCents) || requiredCents < 0) {
    return {
      ok: false,
      reason: "PROVIDER_ERROR",
      availableCents: null,
      error: `Invalid requiredCents: ${requiredCents}`,
    };
  }
  try {
    const balance = await getStripe().balance.retrieve();
    const usdRow = balance.available.find(
      (b) => b.currency?.toLowerCase() === "usd",
    );
    const availableCents = usdRow?.amount ?? 0;
    if (availableCents < requiredCents) {
      return { ok: false, reason: "SHORT", availableCents };
    }
    return { ok: true, availableCents };
  } catch (err: unknown) {
    return {
      ok: false,
      reason: "PROVIDER_ERROR",
      availableCents: null,
      error: err instanceof Error ? err.message : "Unknown Stripe balance error",
    };
  }
}

/**
 * Ripple's own Wise Business balance, read via the SAME provider-agnostic
 * low-level client (`lib/payout/wise-client.ts`) the brand-scoped balance
 * check uses — only the CREDENTIALS differ (platform env vars, not a
 * brand's `PaymentIntegration` row).
 */
export async function checkPlatformWiseBalance(
  requiredCents: number,
): Promise<PhysicalBalanceCheck> {
  if (!Number.isInteger(requiredCents) || requiredCents < 0) {
    return {
      ok: false,
      reason: "PROVIDER_ERROR",
      availableCents: null,
      error: `Invalid requiredCents: ${requiredCents}`,
    };
  }
  const creds = getPlatformWiseCredentials();
  if (!creds.configured) {
    return { ok: false, reason: "NOT_CONFIGURED", availableCents: null };
  }
  try {
    const balances = await wiseGetBalances(
      creds.value.apiToken,
      true,
      creds.value.profileId,
    );
    if (balances === null) {
      return {
        ok: false,
        reason: "PROVIDER_ERROR",
        availableCents: null,
        error: "Unable to read Ripple's Wise balance",
      };
    }
    const availableUsd = sumAvailableBalance(balances, "USD");
    // Dollars -> cents. Round (not floor/ceil) to the nearest cent — a
    // provider float should never land on a fraction of a cent in practice;
    // rounding is the H11/M16-specified, non-biased conversion.
    const availableCents = Math.round(availableUsd * 100);
    if (availableCents < requiredCents) {
      return { ok: false, reason: "SHORT", availableCents };
    }
    return { ok: true, availableCents };
  } catch (err: unknown) {
    return {
      ok: false,
      reason: "PROVIDER_ERROR",
      availableCents: null,
      error: err instanceof Error ? err.message : "Unknown Wise balance error",
    };
  }
}

/**
 * Ripple's own PayPal platform balance, read via PayPal's Transaction Search
 * (Reporting) API — `GET /v1/reporting/balances`, wrapped in the SAME
 * provider-agnostic low-level client (`lib/payout/paypal-client.ts`) the
 * brand-scoped PayPal paths use; only the CREDENTIALS differ (platform env
 * vars, not a brand's `PaymentIntegration` row), exactly like the Wise
 * sibling above.
 *
 * Supersedes the always-UNVERIFIABLE stub this function used to be. That stub
 * made the router HOLD the PayPal leg with a CRITICAL alert on EVERY tick, so
 * the escrow PayPal rail could never pay anyone at all. Everything about
 * failing CLOSED is preserved — network error, bad credentials, missing
 * permission, malformed payload and unparseable amounts all still return the
 * not-ok shape and still HOLD the leg. The one and only new outcome is
 * `ok: true` after a balance was ACTUALLY read.
 *
 * UNVERIFIABLE is retained for precisely the case it was coined for, now
 * detected instead of assumed: the platform REST app authenticates fine but
 * PayPal refuses the balance read for want of the Transaction Search feature.
 * That is "credentials configured, no reliable way to read the balance" — a
 * standing config gap an admin must close in the PayPal dashboard, not a
 * transient provider error, so it keeps its own distinct reason rather than
 * hiding inside PROVIDER_ERROR.
 *
 * Environment: `paypalGetBalances` resolves its host through
 * `getPayPalBaseUrl`, so the existing double gate still holds — PayPal's LIVE
 * API is contacted only when `PLATFORM_PAYPAL_MODE` AND the app-wide
 * `PAYMENT_MODE` BOTH say live. This is a READ-ONLY endpoint; it cannot move
 * money in either environment.
 *
 * Latency: called inside `withTreasuryCheckLock`, so it is bounded — two
 * sequential calls (OAuth token, then balances), each capped by the same
 * `REQUEST_TIMEOUT_MS` the Wise sibling uses, with no retry loop.
 */
export async function checkPlatformPayPalBalance(
  requiredCents: number,
): Promise<PhysicalBalanceCheck> {
  if (!Number.isInteger(requiredCents) || requiredCents < 0) {
    return {
      ok: false,
      reason: "PROVIDER_ERROR",
      availableCents: null,
      error: `Invalid requiredCents: ${requiredCents}`,
    };
  }
  const creds = getPlatformPayPalCredentials();
  if (!creds.configured) {
    return { ok: false, reason: "NOT_CONFIGURED", availableCents: null };
  }
  try {
    const result = await paypalGetBalances(
      creds.value.clientId,
      creds.value.clientSecret,
      creds.value.mode === "live",
    );
    if (!result.ok) {
      return {
        ok: false,
        reason: result.kind === "PERMISSION" ? "UNVERIFIABLE" : "PROVIDER_ERROR",
        availableCents: null,
        error: result.error,
      };
    }

    // Escrow is USD-only (spec §5) — PayPal reports one row per currency held,
    // so the USD row is selected explicitly. An unreadable USD amount is a
    // failure, never a zero.
    const usd = selectAvailableBalanceCents(result.balances, "USD");
    if (!usd.ok) {
      return {
        ok: false,
        reason: "PROVIDER_ERROR",
        availableCents: null,
        error: usd.error,
      };
    }

    const { availableCents } = usd;
    if (availableCents < requiredCents) {
      return {
        ok: false,
        reason: "SHORT",
        availableCents,
        // Both are honest SHORTs, but "holds no USD balance at all" almost
        // always means this rail was never funded, not that it ran low — worth
        // saying out loud in the CRITICAL alert rather than leaving an
        // operator to infer it from a bare 0.
        ...(usd.found
          ? {}
          : { error: "Ripple's PayPal account holds no USD balance" }),
      };
    }
    return { ok: true, availableCents };
  } catch (err: unknown) {
    return {
      ok: false,
      reason: "PROVIDER_ERROR",
      availableCents: null,
      error: err instanceof Error ? err.message : "Unknown PayPal balance error",
    };
  }
}

// ─── Live-mode parity guard (H11/M16) ─────────────────────────────────────

export type PlatformCredentialModeCoherence =
  | { coherent: true }
  | { coherent: false; rail: "PAYPAL"; appMode: "live" | "sandbox"; platformMode: "live" | "sandbox" };

/**
 * Refuses to let a rail dispatch when the app-wide `PAYMENT_MODE` and the
 * platform credential's OWN mode disagree.
 *
 * Wise has no independent mode: `getWiseBaseUrl` always derives LIVE-vs-
 * SANDBOX from `PAYMENT_MODE` alone (see lib/payout/platform-credentials.ts's
 * `verifyPlatformWiseCredentials` doc comment — "There is no separate
 * PLATFORM_WISE_MODE env"), so Wise can never diverge from the app switch by
 * construction — nothing to assert.
 *
 * PayPal DOES have its own independent `PLATFORM_PAYPAL_MODE` env, and
 * `getPayPalBase` in lib/payout/paypal-payouts.ts already double-gates
 * (sandbox wins unless BOTH `PAYMENT_MODE=live` AND the passed `live` flag
 * are true) — so a mismatch can never accidentally send LIVE money by
 * itself. But an INCOHERENT config (e.g. `PAYMENT_MODE=live` in production
 * with `PLATFORM_PAYPAL_MODE` left at its sandbox default) silently routes
 * every real disbursement to PayPal's sandbox API, where it authenticates
 * against Ripple's LIVE client id/secret and fails — creators never get
 * paid, with a confusing auth error instead of a clear diagnostic. This
 * guard makes that misconfiguration LOUD instead of a mystery.
 */
export function checkPlatformCredentialModeCoherence(): PlatformCredentialModeCoherence {
  const appLive = process.env.PAYMENT_MODE === "live";
  const platformPayPalLive = getPlatformPayPalMode() === "live";
  if (appLive !== platformPayPalLive) {
    return {
      coherent: false,
      rail: "PAYPAL",
      appMode: appLive ? "live" : "sandbox",
      platformMode: platformPayPalLive ? "live" : "sandbox",
    };
  }
  return { coherent: true };
}

export type EscrowAccountEnvironmentCoherence =
  | { coherent: true }
  | { coherent: false; appMode: "live" | "sandbox"; accountEnvironment: "LIVE" | "SANDBOX" };

/**
 * Round 2 (H11) — `EscrowAccount.providerEnvironment` is stamped ONCE at
 * account creation (lib/escrow/account.ts `getOrCreateEscrowAccount`) and
 * every ledger entry it ever posts denormalizes that SAME value (ledger.ts).
 * If the app-wide `PAYMENT_MODE` and an account's stamped environment ever
 * disagree — e.g. a SANDBOX-created account whose brand later got flipped
 * into a LIVE-running app without a matching account migration — every
 * disbursement for that ONE brand would silently execute against the wrong
 * provider environment while every OTHER brand runs correctly. Checked
 * per-cycle (not just globally, unlike `checkPlatformCredentialModeCoherence`)
 * because this is a PER-ACCOUNT property, not a platform-wide one.
 */
export function checkEscrowAccountEnvironmentCoherence(
  accountProviderEnvironment: "LIVE" | "SANDBOX",
): EscrowAccountEnvironmentCoherence {
  const appLive = process.env.PAYMENT_MODE === "live";
  const accountLive = accountProviderEnvironment === "LIVE";
  if (appLive !== accountLive) {
    return {
      coherent: false,
      appMode: appLive ? "live" : "sandbox",
      accountEnvironment: accountProviderEnvironment,
    };
  }
  return { coherent: true };
}
