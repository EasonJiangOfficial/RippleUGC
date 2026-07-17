/**
 * Allowlist of countries in which a creator may open a Stripe Connect Express
 * payout account under RippleUGC's US-based platform, using CROSS-BORDER PAYOUTS.
 *
 * Derivation — docs.stripe.com/connect/cross-border-payouts (fetched 2026-07-15):
 *   "Platforms based in the United States, United Kingdom, EEA, Canada, and
 *    Switzerland can transfer funds to connected accounts located in any of these
 *    same regions."
 * A US platform can therefore pay connected accounts in the US, the UK, the EEA,
 * Canada, and Switzerland.
 *
 * SERVICE AGREEMENT (important): cross-border payouts use the DEFAULT (full)
 * service agreement — NOT `tos_acceptance.service_agreement="recipient"`. The
 * docs state: "You can't make cross-border payouts to connected accounts under a
 * recipient service agreement. For those accounts, use Global payouts." So the
 * account-creation call must NOT set a service_agreement for these countries: the
 * exact same Express + `transfers` capability call used for US works for all of
 * them. (`recipient` + Global Payouts is a different product/architecture and is
 * intentionally out of scope here.)
 *
 * MONEY MODEL: the brand funds in USD and transfers stay in USD (the platform's
 * settlement currency). Stripe applies any currency conversion to the creator's
 * local currency itself — per docs.stripe.com/connect/currencies the FX can occur
 * on the TRANSFER (when the platform and connected-account balance currencies
 * differ) or later at the bank payout, so we do NOT promise a single fixed
 * conversion step here; a cross-border fee and FX spread may apply. No currency is
 * threaded into transfers — see lib/stripe/connect.ts createTransfer (currency "usd").
 *
 * The `country` param on account creation needs an ISO 3166-1 alpha-2 code, not a
 * region, so "EEA" is expanded to its member states (EU-27 + Iceland,
 * Liechtenstein, Norway). This enumeration is a REVIEWED constant: the docs name
 * the region ("EEA"), not each country, so per-country Connect availability should
 * be confirmed in the Stripe dashboard / test mode before the feature is enabled.
 */

/** ISO 3166-1 alpha-2 code -> English display name. Keys are the source of truth. */
export const SUPPORTED_PAYOUT_COUNTRIES = {
  US: "United States",
  CA: "Canada",
  GB: "United Kingdom",
  CH: "Switzerland",
  // EEA — EU member states (EU-27)
  AT: "Austria",
  BE: "Belgium",
  BG: "Bulgaria",
  HR: "Croatia",
  CY: "Cyprus",
  CZ: "Czechia",
  DK: "Denmark",
  EE: "Estonia",
  FI: "Finland",
  FR: "France",
  DE: "Germany",
  GR: "Greece",
  HU: "Hungary",
  IE: "Ireland",
  IT: "Italy",
  LV: "Latvia",
  LT: "Lithuania",
  LU: "Luxembourg",
  MT: "Malta",
  NL: "Netherlands",
  PL: "Poland",
  PT: "Portugal",
  RO: "Romania",
  SK: "Slovakia",
  SI: "Slovenia",
  ES: "Spain",
  SE: "Sweden",
  // EEA — non-EU members
  IS: "Iceland",
  LI: "Liechtenstein",
  NO: "Norway",
} as const;

/** A supported ISO alpha-2 payout country code (e.g. "US", "CA"). */
export type SupportedPayoutCountry = keyof typeof SUPPORTED_PAYOUT_COUNTRIES;

/** Default account country — unchanged historical behavior (existing creators). */
export const DEFAULT_PAYOUT_COUNTRY: SupportedPayoutCountry = "US";

/**
 * Strict membership test for a payout country. Exact ISO alpha-2, UPPERCASE only —
 * a lowercase or unknown code returns false. Callers that accept lenient client
 * input should normalize (uppercase/trim) BEFORE calling this. Used at the API
 * boundary to reject an unsupported country before any Stripe call.
 */
export function isSupportedPayoutCountry(
  code: unknown,
): code is SupportedPayoutCountry {
  return (
    typeof code === "string" &&
    Object.prototype.hasOwnProperty.call(SUPPORTED_PAYOUT_COUNTRIES, code)
  );
}

export interface PayoutCountryOption {
  code: SupportedPayoutCountry;
  name: string;
}

/**
 * Options for a country <select>, with the default (US) first and the remainder
 * sorted alphabetically by display name. Derived from the map so the two never
 * drift.
 */
export const SUPPORTED_PAYOUT_COUNTRY_OPTIONS: readonly PayoutCountryOption[] =
  (() => {
    const all = (
      Object.entries(SUPPORTED_PAYOUT_COUNTRIES) as [
        SupportedPayoutCountry,
        string,
      ][]
    ).map(([code, name]) => ({ code, name }));
    const def = all.find((o) => o.code === DEFAULT_PAYOUT_COUNTRY);
    const rest = all
      .filter((o) => o.code !== DEFAULT_PAYOUT_COUNTRY)
      .sort((a, b) => a.name.localeCompare(b.name));
    return def ? [def, ...rest] : rest;
  })();
