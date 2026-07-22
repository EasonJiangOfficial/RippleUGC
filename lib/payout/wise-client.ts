/**
 * Wise Business API wrapper for payout integrations.
 *
 * Sandbox-first: even if the brand stores `live=true`, we only hit live
 * endpoints when the app itself is in live mode (PAYMENT_MODE=live).
 *
 * Never log the decrypted API token.
 */

const WISE_SANDBOX_BASE = "https://api.sandbox.transferwise.tech";
const WISE_LIVE_BASE = "https://api.wise.com";
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * Returns the correct Wise base URL based on both the brand's `live` flag
 * AND the global `PAYMENT_MODE` env var. Sandbox wins unless both indicate
 * live.
 */
export function getWiseBaseUrl(live: boolean): string {
  const appIsLive = process.env.PAYMENT_MODE === "live";
  return live && appIsLive ? WISE_LIVE_BASE : WISE_SANDBOX_BASE;
}

export interface WiseProfile {
  id: number;
  type: string;
  details: {
    name?: string;
    businessName?: string;
    firstName?: string;
    lastName?: string;
  };
}

/**
 * Fetches the list of profiles the token has access to. Throws a sanitized
 * Error on failure.
 */
export async function wiseGetProfiles(
  token: string,
  live: boolean,
): Promise<WiseProfile[]> {
  const base = getWiseBaseUrl(live);

  let res: Response;
  try {
    res = await fetch(`${base}/v2/profiles`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err: unknown) {
    if (err instanceof Error && err.name === "TimeoutError") {
      throw new Error("Wise request timed out");
    }
    throw new Error("Unable to reach Wise");
  }

  if (res.status === 401 || res.status === 403) {
    throw new Error("Wise API token is invalid or unauthorized");
  }

  if (!res.ok) {
    throw new Error(`Wise request failed (status ${res.status})`);
  }

  let parsed: unknown;
  try {
    parsed = await res.json();
  } catch {
    throw new Error("Wise returned an invalid response");
  }

  if (!Array.isArray(parsed)) {
    throw new Error("Wise returned unexpected profile payload");
  }

  return (parsed as WiseProfile[]).filter(
    (p) => typeof p?.id === "number" && typeof p?.type === "string",
  );
}

/**
 * A single Wise balance account (v4). We only read the available `amount` and
 * `currency` — enough for the batch pre-flight (is there enough USD to cover the
 * whole cycle?). Wise returns `amount.value` as the AVAILABLE balance (reserved
 * funds are exposed separately as `reservedAmount`), so summing `amount.value`
 * over the USD STANDARD balances is the spendable figure.
 */
export interface WiseBalance {
  currency: string;
  amount: { value: number; currency: string };
}

/**
 * Fetches the brand's Wise balance accounts (v4 balances endpoint). Used by the
 * batch pre-flight to confirm the brand has enough available USD to cover the whole
 * cycle BEFORE any transfer is sent (all-or-nothing — never half-drain a cycle).
 *
 * Returns null on ANY error (network, auth, unexpected shape) so the caller can
 * fail closed and send NOTHING rather than proceed on an unknown balance.
 *
 * NOTE (assumption, logged as a CONCERN): validated against Wise's DOCUMENTED v4
 * balances contract — `GET /v4/profiles/{profileId}/balances?types=STANDARD`
 * returns an array of balance objects each with `{ currency, amount: { value } }`.
 * Not exercised against a live/sandbox Wise account in this change.
 */
export async function wiseGetBalances(
  token: string,
  live: boolean,
  profileId: number,
): Promise<WiseBalance[] | null> {
  const base = getWiseBaseUrl(live);

  let res: Response;
  try {
    res = await fetch(`${base}/v4/profiles/${profileId}/balances?types=STANDARD`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    return null;
  }

  if (!res.ok) return null;

  let parsed: unknown;
  try {
    parsed = await res.json();
  } catch {
    return null;
  }

  if (!Array.isArray(parsed)) return null;

  return (parsed as WiseBalance[]).filter(
    (b) =>
      b != null &&
      typeof b.currency === "string" &&
      b.amount != null &&
      typeof b.amount.value === "number" &&
      // Drop non-finite amounts (NaN/±Infinity from a malformed payload) so a
      // corrupt balance can never inflate the spendable figure — a preflight
      // must fail CLOSED, never send more because the provider returned garbage.
      Number.isFinite(b.amount.value),
  );
}

/**
 * Sums the AVAILABLE balance (in dollars) the brand holds in the given currency.
 * Case-insensitive currency match; returns 0 when there is no matching balance.
 *
 * Hardened for the money preflight (spec 7.1): tolerates malformed rows (null
 * entry, non-string currency, missing amount) and skips non-finite values
 * (NaN/±Infinity) so a corrupt provider response can never over-state available
 * funds. Negative balances are summed as-is (a real, spendable-reducing figure).
 * Duplicate/multiple matching-currency rows are summed together.
 */
export function sumAvailableBalance(
  balances: WiseBalance[],
  currency: string,
): number {
  const target = currency.toUpperCase();
  return balances
    .filter(
      (b) =>
        b != null &&
        typeof b.currency === "string" &&
        b.currency.toUpperCase() === target &&
        b.amount != null &&
        Number.isFinite(b.amount.value),
    )
    .reduce((sum, b) => sum + b.amount.value, 0);
}

function describeProfile(profile: WiseProfile): string {
  const { details } = profile;
  if (details?.businessName) return details.businessName;
  if (details?.name) return details.name;
  if (details?.firstName || details?.lastName) {
    return [details.firstName, details.lastName].filter(Boolean).join(" ").trim();
  }
  return profile.type === "BUSINESS" ? "Business profile" : "Personal profile";
}

export type WiseTestResult =
  | { ok: true; profileId: number; profileName: string; profileType: string }
  | { ok: false; error: string };

/**
 * Validates the Wise API token by listing profiles, preferring the first
 * BUSINESS profile. Returns structured success or failure.
 */
export async function wiseTestConnection(
  token: string,
  live: boolean,
): Promise<WiseTestResult> {
  let profiles: WiseProfile[];
  try {
    profiles = await wiseGetProfiles(token, live);
  } catch (err: unknown) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Unknown Wise error",
    };
  }

  if (profiles.length === 0) {
    return { ok: false, error: "No Wise profiles associated with this token" };
  }

  const businessProfile = profiles.find((p) => p.type === "BUSINESS");
  const chosen = businessProfile ?? profiles[0];

  return {
    ok: true,
    profileId: chosen.id,
    profileName: describeProfile(chosen),
    profileType: chosen.type,
  };
}

/** Case-insensitive test for the BUSINESS profile type. */
function isBusinessProfile(p: WiseProfile): boolean {
  return typeof p.type === "string" && p.type.toUpperCase() === "BUSINESS";
}

/** A profile candidate surfaced to the connect UI for EXPLICIT selection. */
export interface WiseProfileChoice {
  id: number;
  name: string;
  type: string;
}

/**
 * Result of resolving which Wise profile to persist for payouts:
 *  - `ok:true`  — a single, unambiguous business profile was chosen.
 *  - `ok:false, needsSelection:true` — multiple business profiles exist (or the
 *    requested id did not match one); the caller must present `profiles` and
 *    re-submit with an explicit `wiseProfileId`. NOT an error state.
 *  - `ok:false` (no `needsSelection`) — a genuine failure (unreachable token,
 *    no profiles, or a PERSONAL-only token with no business profile).
 */
export type WiseProfileResolution =
  | { ok: true; profileId: number; profileName: string; profileType: string }
  | {
      ok: false;
      needsSelection: true;
      profiles: WiseProfileChoice[];
      error: string;
    }
  | { ok: false; needsSelection?: false; error: string };

/**
 * Resolves the Wise profile to persist for payouts, requiring an EXPLICIT
 * business-profile choice instead of silently grabbing "the first" profile
 * (G13 — a multi-business token could otherwise debit the wrong balance).
 *
 * Rules (spec 4.2 / 7.1):
 *  - Unreachable/invalid token → `{ ok:false }` with a sanitized message.
 *  - No profiles at all → `{ ok:false }`.
 *  - No BUSINESS profile (PERSONAL-only token) → explicit `{ ok:false }`
 *    rejection with an actionable message; Business is required by default.
 *  - Exactly one BUSINESS profile and no requested id → auto-select it.
 *  - Multiple BUSINESS profiles and no requested id → `needsSelection`.
 *  - A `requestedProfileId` that maps to a BUSINESS profile → select it.
 *  - A `requestedProfileId` that does NOT map to a BUSINESS profile →
 *    `needsSelection` (re-prompt with the valid candidates).
 *
 * The token is trimmed before use and is NEVER returned in any branch.
 */
export async function wiseResolveProfileSelection(
  token: string,
  live: boolean,
  requestedProfileId?: number,
): Promise<WiseProfileResolution> {
  const trimmed = token.trim();
  if (!trimmed) {
    return { ok: false, error: "Wise API token is required" };
  }

  let profiles: WiseProfile[];
  try {
    profiles = await wiseGetProfiles(trimmed, live);
  } catch (err: unknown) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Unknown Wise error",
    };
  }

  if (profiles.length === 0) {
    return { ok: false, error: "No Wise profiles associated with this token" };
  }

  const businessProfiles = profiles.filter(isBusinessProfile);

  if (businessProfiles.length === 0) {
    return {
      ok: false,
      error:
        "Wise payouts require a business profile. This token only has a personal profile — switch to a Wise Business account and generate the token there.",
    };
  }

  const toChoice = (p: WiseProfile): WiseProfileChoice => ({
    id: p.id,
    name: describeProfile(p),
    type: p.type,
  });

  if (requestedProfileId != null) {
    const match = businessProfiles.find((p) => p.id === requestedProfileId);
    if (!match) {
      return {
        ok: false,
        needsSelection: true,
        profiles: businessProfiles.map(toChoice),
        error:
          "The selected Wise profile is not a business profile on this token. Choose one of the listed business profiles.",
      };
    }
    return {
      ok: true,
      profileId: match.id,
      profileName: describeProfile(match),
      profileType: match.type,
    };
  }

  if (businessProfiles.length === 1) {
    const only = businessProfiles[0];
    return {
      ok: true,
      profileId: only.id,
      profileName: describeProfile(only),
      profileType: only.type,
    };
  }

  return {
    ok: false,
    needsSelection: true,
    profiles: businessProfiles.map(toChoice),
    error:
      "Multiple Wise business profiles found. Choose which one to use for payouts.",
  };
}
