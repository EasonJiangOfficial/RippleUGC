/**
 * PayPal REST API wrapper for payout integrations.
 *
 * Sandbox-first: even if the brand stores `live=true`, we only hit live
 * endpoints when the app itself is in live mode (PAYMENT_MODE=live).
 *
 * All calls use the global `fetch` with a 10s timeout, and never log
 * decrypted credentials on the server side.
 */

const PAYPAL_SANDBOX_BASE = "https://api-m.sandbox.paypal.com";
const PAYPAL_LIVE_BASE = "https://api-m.paypal.com";
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * Returns the correct PayPal base URL based on both the brand's `live` flag
 * AND the global `PAYMENT_MODE` env var. Sandbox wins unless both indicate
 * live. This double gate means a misconfigured brand setting cannot cause
 * live money movement in a staging environment.
 */
export function getPayPalBaseUrl(live: boolean): string {
  const appMode = process.env.PAYMENT_MODE;
  const appIsLive = appMode === "live";
  return live && appIsLive ? PAYPAL_LIVE_BASE : PAYPAL_SANDBOX_BASE;
}

interface PayPalAccessTokenResponse {
  access_token?: string;
  error?: string;
  error_description?: string;
}

interface PayPalUserInfoResponse {
  email?: string;
  user_id?: string;
  name?: string;
  payer_id?: string;
}

/**
 * Exchanges client credentials for an access token using the standard
 * OAuth2 client_credentials grant. Throws a sanitized Error on failure.
 */
export async function paypalGetAccessToken(
  clientId: string,
  clientSecret: string,
  live: boolean,
): Promise<string> {
  const base = getPayPalBaseUrl(live);
  const basicAuth = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");

  let res: Response;
  try {
    res = await fetch(`${base}/v1/oauth2/token`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${basicAuth}`,
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: "grant_type=client_credentials",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err: unknown) {
    if (err instanceof Error && err.name === "TimeoutError") {
      throw new Error("PayPal request timed out");
    }
    throw new Error("Unable to reach PayPal");
  }

  let parsed: PayPalAccessTokenResponse | null = null;
  try {
    parsed = (await res.json()) as PayPalAccessTokenResponse;
  } catch {
    // Ignore — will be handled below when access_token is missing.
  }

  if (!res.ok || !parsed?.access_token) {
    const message =
      parsed?.error_description ||
      parsed?.error ||
      `PayPal authentication failed (status ${res.status})`;
    throw new Error(message);
  }

  return parsed.access_token;
}

export type PayPalTestResult =
  | { ok: true; accountEmail?: string; accountId?: string }
  | { ok: false; error: string };

/**
 * Verifies credentials by obtaining an access token, then attempts to call
 * the OAuth2 userinfo endpoint to surface the connected account email.
 * Userinfo failure is non-fatal — the base credentials are still valid.
 */
export async function paypalTestConnection(
  clientId: string,
  clientSecret: string,
  live: boolean,
): Promise<PayPalTestResult> {
  let token: string;
  try {
    token = await paypalGetAccessToken(clientId, clientSecret, live);
  } catch (err: unknown) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Unknown PayPal error",
    };
  }

  const base = getPayPalBaseUrl(live);
  try {
    const res = await fetch(
      `${base}/v1/identity/oauth2/userinfo?schema=paypalv1.1`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
    if (res.ok) {
      const info = (await res.json()) as PayPalUserInfoResponse;
      return {
        ok: true,
        accountEmail: info.email,
        accountId: info.user_id || info.payer_id,
      };
    }
  } catch {
    // Non-fatal — the credentials are valid even if userinfo is unreachable.
  }

  return { ok: true };
}
