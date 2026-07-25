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

// ─── Platform balance read (Transaction Search / Reporting API) ───────────────

/**
 * A PayPal money object. Amounts are always DECIMAL STRINGS ("100.50"), never
 * JSON numbers — see `decimalStringToCents` for why that matters.
 */
export interface PayPalMoney {
  currency_code?: string;
  value?: string;
}

/**
 * One row of `GET /v1/reporting/balances` — a single currency the account
 * holds. `available_balance` is the SPENDABLE figure; `total_balance` includes
 * money PayPal is still holding back (`withheld_balance`), so a treasury
 * pre-check must never read `total_balance`.
 *
 * Every field is optional because this is an untrusted wire shape: the payload
 * is validated where it is consumed, not assumed.
 */
export interface PayPalBalance {
  /** ISO-4217 code for the row; the nested money objects repeat it. */
  currency?: string;
  primary?: boolean;
  total_balance?: PayPalMoney;
  available_balance?: PayPalMoney;
  withheld_balance?: PayPalMoney;
}

export type PayPalBalancesResult =
  | { ok: true; balances: PayPalBalance[] }
  | {
      ok: false;
      /**
       * PERMISSION — the REST app authenticated fine, but PayPal refused the
       *   balance read for lack of permission. STRUCTURAL, not transient:
       *   retrying never helps until an admin enables the "Transaction Search"
       *   feature on the platform REST app in the PayPal developer dashboard
       *   (that feature is what grants the
       *   `https://uri.paypal.com/services/reporting/balances/read` scope).
       * AUTH — the client id/secret themselves were rejected (wrong creds, or
       *   live creds pointed at sandbox / vice versa).
       * NETWORK — PayPal was unreachable or the request timed out.
       * HTTP — some other non-2xx (429 / 5xx): provider-side, retryable later.
       * MALFORMED — 2xx whose body is not the documented `{ balances: [...] }`.
       */
      kind: "PERMISSION" | "AUTH" | "NETWORK" | "HTTP" | "MALFORMED";
      error: string;
    };

interface PayPalErrorBody {
  name?: string;
  message?: string;
  details?: Array<{ issue?: string; description?: string }>;
}

/** Builds a sanitized "(status N: NAME/ISSUE)" suffix — never echoes credentials. */
function describePayPalError(status: number, body: PayPalErrorBody | null): string {
  const parts = [body?.name, body?.details?.[0]?.issue].filter(
    (p): p is string => typeof p === "string" && p.length > 0,
  );
  return parts.length > 0 ? `status ${status}: ${parts.join("/")}` : `status ${status}`;
}

/**
 * Reads the account's balances via PayPal's Transaction Search (Reporting) API:
 * `GET /v1/reporting/balances`, OAuth scope
 * `https://uri.paypal.com/services/reporting/balances/read`.
 * Docs: https://developer.paypal.com/docs/api/transaction-search/v1/#balances_get
 *
 * Chosen over any Orders/Payouts-adjacent endpoint because it is the ONLY
 * documented REST endpoint that reports an account's own held funds, and it is
 * read-only — it cannot move money even if called by mistake.
 *
 * Deliberately does NOT pass the optional `currency_code` filter: an account
 * that holds no balance in the requested currency is a case the caller must be
 * able to see and handle (0 available), not one to let PayPal turn into an
 * error. The USD row is selected client-side by `selectAvailableBalanceCents`.
 *
 * NEVER throws, NEVER retries, and every leg is bounded by the same
 * `REQUEST_TIMEOUT_MS` the rest of this module uses — it is called from inside
 * the escrow treasury lock, where a hung request would stall the whole tick.
 * Worst case is two sequential bounded calls (OAuth token, then balances).
 *
 * NOTE (assumption, logged as a CONCERN): validated against PayPal's DOCUMENTED
 * Transaction Search v1.9 contract, not exercised against a real PayPal
 * account — the platform credentials live only in Railway/Vercel.
 */
export async function paypalGetBalances(
  clientId: string,
  clientSecret: string,
  live: boolean,
): Promise<PayPalBalancesResult> {
  let token: string;
  try {
    token = await paypalGetAccessToken(clientId, clientSecret, live);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown PayPal error";
    const unreachable =
      message === "PayPal request timed out" || message === "Unable to reach PayPal";
    return { ok: false, kind: unreachable ? "NETWORK" : "AUTH", error: message };
  }

  const base = getPayPalBaseUrl(live);

  let res: Response;
  try {
    res = await fetch(`${base}/v1/reporting/balances`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err: unknown) {
    return {
      ok: false,
      kind: "NETWORK",
      error:
        err instanceof Error && err.name === "TimeoutError"
          ? "PayPal balance request timed out"
          : "Unable to reach PayPal",
    };
  }

  if (!res.ok) {
    let body: PayPalErrorBody | null = null;
    try {
      body = (await res.json()) as PayPalErrorBody;
    } catch {
      // Non-JSON error body — the status alone still classifies it.
    }
    const described = describePayPalError(res.status, body);

    if (res.status === 403 || body?.name === "NOT_AUTHORIZED") {
      return {
        ok: false,
        kind: "PERMISSION",
        error:
          `PayPal refused the balance read (${described}). Enable the ` +
          `"Transaction Search" feature on the platform PayPal REST app so it ` +
          `is granted the reporting/balances/read scope.`,
      };
    }
    if (res.status === 401) {
      return {
        ok: false,
        kind: "AUTH",
        error: `PayPal rejected the balance read credentials (${described})`,
      };
    }
    return { ok: false, kind: "HTTP", error: `PayPal balance read failed (${described})` };
  }

  let parsed: unknown;
  try {
    parsed = await res.json();
  } catch {
    return {
      ok: false,
      kind: "MALFORMED",
      error: "PayPal balance response was not valid JSON",
    };
  }

  const balances = (parsed as { balances?: unknown } | null)?.balances;
  if (!Array.isArray(balances)) {
    return {
      ok: false,
      kind: "MALFORMED",
      error: "PayPal balance response did not contain a `balances` array",
    };
  }

  return { ok: true, balances: balances as PayPalBalance[] };
}

/**
 * Exact decimal-string -> integer cents.
 *
 * `Number(value) * 100` is NOT safe on a money path: IEEE-754 makes
 * `1234.56 * 100` come out as `123455.99999999999`, which truncates a cent
 * short, and `0.29 * 100` as `28.999999999999996`. Parsing the whole and
 * fractional halves as separate integers keeps the conversion exact for every
 * input, with no rounding decision to get wrong.
 *
 * Returns null for anything that is not a plain decimal with AT MOST two
 * fractional digits (USD has exactly two): scientific notation, thousands
 * separators, a JSON number instead of a string, three-plus decimals, or a
 * magnitude past `Number.MAX_SAFE_INTEGER` cents. A treasury check must reject
 * an amount it cannot represent exactly rather than silently round it.
 */
export function decimalStringToCents(raw: unknown): number | null {
  if (typeof raw !== "string") return null;
  const match = /^(-)?(\d+)(?:\.(\d{1,2}))?$/.exec(raw.trim());
  if (!match) return null;
  const [, sign, whole, fraction = ""] = match;
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents)) return null;
  return sign === "-" ? -cents : cents;
}

export type PayPalCurrencyBalance =
  | { ok: true; availableCents: number; found: boolean }
  | { ok: false; error: string };

/**
 * Picks ONE currency's AVAILABLE (spendable — never `total_balance`, which
 * includes withheld funds) balance out of a `/v1/reporting/balances` response
 * and converts it to integer cents. Case-insensitive currency match.
 *
 * Sibling of wise-client's `sumAvailableBalance`, with two differences the
 * money path forces:
 *  - no matching row at all reports `found: false` with 0 cents — the account
 *    genuinely holds nothing in that currency, which is a real answer, not an
 *    error — so a caller can say so precisely instead of alerting a fake
 *    provider failure; and
 *  - a matching row whose amount cannot be converted EXACTLY reports
 *    `ok: false`. Treating an unreadable balance as zero would be a lie in the
 *    safe direction, and treating it as cash would be a lie in the unsafe one.
 * Multiple rows for one currency are summed (PayPal returns one per currency;
 * summing matches the Wise sibling and can only ever be right).
 */
export function selectAvailableBalanceCents(
  balances: PayPalBalance[],
  currency: string,
): PayPalCurrencyBalance {
  const target = currency.toUpperCase();
  const matches = balances.filter((b) => {
    if (b == null) return false;
    const code = b.currency ?? b.available_balance?.currency_code;
    return typeof code === "string" && code.toUpperCase() === target;
  });

  if (matches.length === 0) return { ok: true, availableCents: 0, found: false };

  let availableCents = 0;
  for (const row of matches) {
    const cents = decimalStringToCents(row.available_balance?.value);
    if (cents === null) {
      return {
        ok: false,
        error: `PayPal returned an unreadable ${target} available balance`,
      };
    }
    availableCents += cents;
  }
  return { ok: true, availableCents, found: true };
}
