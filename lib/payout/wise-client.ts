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
      typeof b.amount.value === "number",
  );
}

/**
 * Sums the AVAILABLE balance (in dollars) the brand holds in the given currency.
 * Case-insensitive currency match; returns 0 when there is no matching balance.
 */
export function sumAvailableBalance(
  balances: WiseBalance[],
  currency: string,
): number {
  return balances
    .filter((b) => b.currency.toUpperCase() === currency.toUpperCase())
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
