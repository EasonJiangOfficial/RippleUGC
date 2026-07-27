/**
 * Platform (Ripple-owned) payout credentials — read from ENVIRONMENT
 * VARIABLES only. There is no database model and no admin write UI for
 * these credentials (owner decision 2026-07-23, superseding an earlier
 * DB-backed design for this unit). Rotation is "update the env var(s) +
 * redeploy" — on BOTH runtimes that need them: the Vercel web app (this
 * accessor, consumed by the admin status/verify routes) and the Railway
 * worker (which the escrow disbursement router — Unit U4 — will import this
 * same module into once it's built; this unit does NOT wire disbursement).
 *
 * These are RIPPLE'S OWN Wise/PayPal accounts, used to pay creators OUT OF
 * escrow. They are NOT a brand's connected credentials — those stay exactly
 * as they are today, DB-backed and brand-scoped, in
 * `lib/payout/wise-payouts.ts` (`loadWiseIntegration`) and
 * `lib/payout/paypal-payouts.ts` (`PaymentIntegration` lookups). This module
 * intentionally does not touch either of those files.
 *
 * Every function here is written to NEVER log, throw-with, or return the
 * raw secret values — only presence booleans, provider-reported balances,
 * and sanitized error strings. `verifyPlatform*Credentials` make LIVE
 * network calls to the provider and must only ever be invoked from an
 * admin-gated action (the "Verify" button), never from a hot/user-facing
 * path.
 */
import {
  wiseGetProfiles,
  wiseGetBalances,
  sumAvailableBalance,
  getWiseBaseUrl,
} from "@/lib/payout/wise-client";
import { paypalTestConnection, getPayPalBaseUrl } from "@/lib/payout/paypal-client";

export type EnvironmentMode = "sandbox" | "live";
/** @deprecated use {@link EnvironmentMode} — kept as an alias, this now also
 * governs Wise, not just PayPal. */
export type PlatformPayPalMode = EnvironmentMode;

export interface PlatformWiseCredentials {
  apiToken: string;
  profileId: number;
}

export interface PlatformPayPalCredentials {
  clientId: string;
  clientSecret: string;
  mode: EnvironmentMode;
}

export type PlatformCredentialLookup<T> =
  | { configured: true; value: T }
  | { configured: false };

/**
 * Reads + validates `PLATFORM_WISE_API_TOKEN` / `PLATFORM_WISE_PROFILE_ID`.
 * Both must be present and the profile id must parse as an integer, or this
 * reports unconfigured (fails closed — never returns a half-populated
 * credential).
 */
export function getPlatformWiseCredentials(): PlatformCredentialLookup<PlatformWiseCredentials> {
  const apiToken = process.env.PLATFORM_WISE_API_TOKEN?.trim();
  const profileIdRaw = process.env.PLATFORM_WISE_PROFILE_ID?.trim();
  if (!apiToken || !profileIdRaw) return { configured: false };

  const profileId = Number(profileIdRaw);
  if (!Number.isInteger(profileId)) return { configured: false };

  return { configured: true, value: { apiToken, profileId } };
}

/** Presence-only check — never exposes any part of the token/profile id. */
export function isPlatformWiseConfigured(): boolean {
  return getPlatformWiseCredentials().configured;
}

/**
 * `PLATFORM_PAYPAL_MODE` — "sandbox" | "live", defaulting to "sandbox" when
 * unset or unrecognized (fail closed: an admin must explicitly opt into
 * live money movement).
 */
export function getPlatformPayPalMode(): EnvironmentMode {
  const raw = process.env.PLATFORM_PAYPAL_MODE?.trim().toLowerCase();
  return raw === "live" ? "live" : "sandbox";
}

// ─── Effective environment (M19: surface what's ACTUALLY contacted) ─────────

/**
 * The app-wide `PAYMENT_MODE` double gate (`getWiseBaseUrl` / `getPayPalBaseUrl`
 * — see those modules) can silently downgrade an admin's live-intent
 * credential to sandbox: e.g. `PLATFORM_PAYPAL_MODE=live` still resolves to
 * PayPal's SANDBOX API when the app-wide `PAYMENT_MODE` env isn't also
 * `"live"`. Reporting the raw env var alone is misleading — an admin reading
 * `mode: "live"` would reasonably assume a Verify actually hit PayPal's live
 * API when it didn't. This surfaces the REAL outcome instead.
 */
export interface EffectiveModeInfo {
  /** What was configured/intended (Wise has no separate mode env — its
   * intent is always "live", i.e. "use whatever this token is capable of";
   * PayPal's is `PLATFORM_PAYPAL_MODE`). */
  requestedMode: EnvironmentMode;
  /** What was ACTUALLY contacted, after the app-wide `PAYMENT_MODE` gate. */
  effectiveMode: EnvironmentMode;
  /** true when the gate downgraded requestedMode -> effectiveMode. */
  gated: boolean;
}

/** Classifies a resolved provider base URL as sandbox/live by hostname —
 * derived from the SAME base-URL functions the live calls actually use
 * (`getWiseBaseUrl`/`getPayPalBaseUrl`), so this can never drift from what
 * was really contacted. */
function classifyBaseUrl(url: string): EnvironmentMode {
  return url.includes("sandbox") ? "sandbox" : "live";
}

/** Wise has no `PLATFORM_WISE_MODE` — the effective environment is whatever
 * the app-wide `PAYMENT_MODE` gate resolves `getWiseBaseUrl(true)` to. */
export function getPlatformWiseEffectiveMode(): EffectiveModeInfo {
  const effectiveMode = classifyBaseUrl(getWiseBaseUrl(true));
  return { requestedMode: "live", effectiveMode, gated: effectiveMode !== "live" };
}

export function getPlatformPayPalEffectiveMode(): EffectiveModeInfo {
  const requestedMode = getPlatformPayPalMode();
  const effectiveMode = classifyBaseUrl(getPayPalBaseUrl(requestedMode === "live"));
  return { requestedMode, effectiveMode, gated: effectiveMode !== requestedMode };
}

/**
 * Reads + validates `PLATFORM_PAYPAL_CLIENT_ID` / `PLATFORM_PAYPAL_CLIENT_SECRET`
 * (+ optional `PLATFORM_PAYPAL_MODE`).
 */
export function getPlatformPayPalCredentials(): PlatformCredentialLookup<PlatformPayPalCredentials> {
  const clientId = process.env.PLATFORM_PAYPAL_CLIENT_ID?.trim();
  const clientSecret = process.env.PLATFORM_PAYPAL_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return { configured: false };

  return {
    configured: true,
    value: { clientId, clientSecret, mode: getPlatformPayPalMode() },
  };
}

/** Presence-only check — never exposes any part of the client id/secret. */
export function isPlatformPayPalConfigured(): boolean {
  return getPlatformPayPalCredentials().configured;
}

// ─── Live verification (admin "Verify" action only) ──────────────────────────

export type PlatformCredentialVerification =
  | { configured: false }
  | {
      configured: true;
      status: "VERIFIED";
      balance?: { currency: string; availableUsd: number };
    }
  | { configured: true; status: "FAILED"; error: string };

/**
 * Verifies the configured platform Wise credentials against the live Wise
 * API: lists the token's profiles (proves the token itself is valid AND
 * that the configured `PLATFORM_WISE_PROFILE_ID` is one this token can
 * actually see — a token/profile mismatch is a distinct, named failure, not
 * a generic one), then reads that profile's USD balance for the readout.
 *
 * `live` is passed as `true` to `wiseGetProfiles`/`wiseGetBalances` — those
 * functions apply the existing double gate (`getWiseBaseUrl`: sandbox wins
 * unless `PAYMENT_MODE=live` too), so this only ever reaches Wise's live
 * endpoint when the whole app is confirmed live. There is no separate
 * `PLATFORM_WISE_MODE` env — Wise mode follows the app-wide switch.
 *
 * Never throws: every failure resolves to `{ status: "FAILED", error }`
 * with a sanitized message (the token is never included, matching
 * `wiseGetProfiles`'s existing error sanitization).
 */
export async function verifyPlatformWiseCredentials(): Promise<PlatformCredentialVerification> {
  const creds = getPlatformWiseCredentials();
  if (!creds.configured) return { configured: false };

  const { apiToken, profileId } = creds.value;

  try {
    const profiles = await wiseGetProfiles(apiToken, true);
    const match = profiles.find((p) => p.id === profileId);
    if (!match) {
      return {
        configured: true,
        status: "FAILED",
        error: `PLATFORM_WISE_PROFILE_ID (${profileId}) is not one of the profiles this token can access`,
      };
    }
  } catch (err: unknown) {
    return {
      configured: true,
      status: "FAILED",
      error: err instanceof Error ? err.message : "Unknown Wise error",
    };
  }

  const balances = await wiseGetBalances(apiToken, true, profileId);
  if (balances === null) {
    return {
      configured: true,
      status: "FAILED",
      error: "Unable to read Wise balance for the configured profile",
    };
  }

  return {
    configured: true,
    status: "VERIFIED",
    balance: {
      currency: "USD",
      availableUsd: sumAvailableBalance(balances, "USD"),
    },
  };
}

/**
 * Verifies the configured platform PayPal credentials by obtaining an
 * OAuth2 client-credentials access token against the configured
 * `PLATFORM_PAYPAL_MODE`'s base URL, reusing `paypalTestConnection` (the
 * exact brand-connect verification primitive) verbatim.
 *
 * A successful token fetch IS the verification signal. Balance is still not
 * reported HERE, but the reason changed (2026-07-26): a reusable platform
 * PayPal balance read now EXISTS — `paypalGetBalances`
 * (lib/payout/paypal-client.ts) wraps PayPal's Reporting API
 * `GET /v1/reporting/balances`, and `checkPlatformPayPalBalance`
 * (lib/escrow/treasury.ts) is the treasury-facing caller that the escrow
 * disburse router and the escrow-backed maturity legs pre-flight against.
 *
 * This function deliberately does NOT call it. Verification answers "are these
 * credentials usable?", and a token fetch answers that on its own; the balance
 * read additionally requires the "Transaction Search" feature to be enabled on
 * the REST app, so folding it in here would turn a credentials check into a
 * PERMISSIONS check and report perfectly good credentials as FAILED. The
 * treasury callers want that distinction (they map a refused balance read to
 * UNVERIFIABLE and HOLD); this one does not. VERIFIED-with-no-balance is a
 * scope choice, not a missing integration.
 */
export async function verifyPlatformPayPalCredentials(): Promise<PlatformCredentialVerification> {
  const creds = getPlatformPayPalCredentials();
  if (!creds.configured) return { configured: false };

  const { clientId, clientSecret, mode } = creds.value;
  const result = await paypalTestConnection(clientId, clientSecret, mode === "live");

  if (!result.ok) {
    return { configured: true, status: "FAILED", error: result.error };
  }
  return { configured: true, status: "VERIFIED" };
}
