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
