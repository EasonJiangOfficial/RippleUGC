/**
 * PayPal Payouts API wrapper — sends money from a brand's PayPal account
 * to a creator via email payout.
 *
 * Sandbox-first: live endpoints are only used when BOTH the brand's integration
 * is marked `live=true` AND `PAYMENT_MODE=live` is set in the environment.
 *
 * Access tokens are cached in-memory per brand for 5 minutes to avoid repeated
 * OAuth round-trips. Never throws — all errors are returned as result objects.
 * Never logs raw client secrets, creator emails, or access tokens.
 */
import { decrypt } from "@/lib/encrypt";
import { prisma } from "@/lib/prisma";
import { sendPartnerPayout } from "@/lib/payout/paypal-partner";

const PAYPAL_SANDBOX_BASE = "https://api-m.sandbox.paypal.com";
const PAYPAL_LIVE_BASE = "https://api-m.paypal.com";
const REQUEST_TIMEOUT_MS = 10_000;
const TOKEN_TTL_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Returns the correct PayPal base URL. Sandbox wins unless both the brand's
 * `live` flag AND `PAYMENT_MODE=live` indicate live mode. This double gate
 * prevents accidental live money movement in staging.
 */
export function getPayPalBase(live: boolean): string {
  if (process.env.PAYMENT_MODE !== "live") return PAYPAL_SANDBOX_BASE;
  return live ? PAYPAL_LIVE_BASE : PAYPAL_SANDBOX_BASE;
}

interface CachedToken {
  token: string;
  expiresAt: number;
  base: string;
}

const tokenCache = new Map<string, CachedToken>();

interface PayPalAccessTokenResponse {
  access_token?: string;
  error?: string;
  error_description?: string;
}

/**
 * Obtains an access token via OAuth2 client_credentials and caches it
 * per brand for 5 minutes. The cache key includes the base URL so that a
 * mode-switch invalidates the cached token.
 */
export async function getAccessToken(
  brandId: string,
  clientId: string,
  clientSecret: string,
  live: boolean,
): Promise<string> {
  const base = getPayPalBase(live);
  const cacheKey = `${brandId}:${base}`;
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() && cached.base === base) {
    return cached.token;
  }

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
    const name = err instanceof Error ? err.name : "";
    if (name === "TimeoutError") {
      throw new Error("PayPal request timed out");
    }
    throw new Error("Unable to reach PayPal");
  }

  let parsed: PayPalAccessTokenResponse | null = null;
  try {
    parsed = (await res.json()) as PayPalAccessTokenResponse;
  } catch {
    // Handled below
  }

  if (!res.ok || !parsed?.access_token) {
    const message =
      parsed?.error_description ||
      parsed?.error ||
      `PayPal authentication failed (status ${res.status})`;
    throw new Error(message);
  }

  tokenCache.set(cacheKey, {
    token: parsed.access_token,
    expiresAt: Date.now() + TOKEN_TTL_MS,
    base,
  });

  return parsed.access_token;
}

export interface PayPalPayoutInput {
  paymentId: string;
  recipientEmail: string;
  amount: number;
  currency: "USD";
  note?: string;
  emailSubject?: string;
  emailMessage?: string;
}

export interface PayPalPayoutResult {
  ok: boolean;
  payoutBatchId?: string;
  requestPayload?: Record<string, unknown>;
  responsePayload?: Record<string, unknown>;
  error?: string;
  /**
   * The `beforeSend` emergency-stop hook refused (or threw), so NO PayPal
   * request was made at all. Distinct from every other `ok:false` on this type:
   * those mean PayPal was asked and something went wrong, this means PayPal was
   * never asked. Money definitively did NOT move and there is no batch id and
   * nothing to reconcile — the caller can safely walk the row back and retry
   * once the stop is lifted.
   */
  haltedBeforeSend?: boolean;
}

export interface SendPayPalPayoutOptions {
  /**
   * FINAL emergency-stop gate, re-read immediately before the provider call and
   * AFTER the caller's claim/fingerprint work. Return `false` to abort: nothing
   * is sent and the result carries `haltedBeforeSend: true`.
   *
   * A THROWING hook FAILS CLOSED (treated as `false`) — a kill switch that
   * cannot be read must never be interpreted as permission to send. This
   * mirrors `SendWisePayoutOptions.beforeFund`.
   *
   * Wise needs this hook because it creates a transfer and funds it in two
   * calls, leaving a window in which money is half-committed. PayPal has no such
   * window — the send is a single POST — so here the hook's job is narrower but
   * still real: it closes the gap between a route's pre-dispatch check and the
   * actual dispatch, which spans the atomic claim, the recipient-fingerprint
   * freeze/verify and their DB round-trips.
   *
   * Optional and absent by default: every existing caller is byte-identical.
   */
  beforeSend?: () => Promise<boolean>;
}

/**
 * The error surfaced when `beforeSend` refuses. Deliberately explicit so an
 * operator can tell a deliberate stop apart from a PayPal rejection at a glance.
 */
export const PAYPAL_SEND_HALTED_ERROR =
  "PayPal sending is halted by the emergency stop — no payout was sent";

interface PayPalPayoutResponse {
  batch_header?: {
    payout_batch_id?: string;
    batch_status?: string;
    sender_batch_header?: { sender_batch_id?: string };
  };
  name?: string;
  message?: string;
  details?: Array<{ issue?: string; description?: string }>;
}

interface PayPalIntegrationRow {
  paypalClientId: string | null;
  paypalClientSecret: string | null;
  paypalLive: boolean;
  status: string;
  paypalFlow?: string | null;
  paypalMerchantId?: string | null;
  paypalOnboardingComplete?: boolean | null;
}

/**
 * Sends a PayPal payout to the given recipient email. Never throws.
 * On success returns `{ ok: true, payoutBatchId }`; on failure returns
 * `{ ok: false, error }` with a sanitized error message suitable for
 * surfacing to the brand UI.
 */
export async function sendPayPalPayout(
  brandId: string,
  input: PayPalPayoutInput,
  opts: SendPayPalPayoutOptions = {},
): Promise<PayPalPayoutResult> {
  try {
    const integration = (await prisma.paymentIntegration.findUnique({
      where: { brandId_provider: { brandId, provider: "PAYPAL" } },
      select: {
        paypalClientId: true,
        paypalClientSecret: true,
        paypalLive: true,
        status: true,
        paypalFlow: true,
        paypalMerchantId: true,
        paypalOnboardingComplete: true,
      },
    })) as PayPalIntegrationRow | null;

    if (!integration || integration.status !== "CONNECTED") {
      return { ok: false, error: "Brand hasn't connected PayPal" };
    }

    // ── FINAL EMERGENCY STOP, immediately before the provider call chain ─────
    // Placed HERE — above the flow branch — rather than deeper inside
    // `sendPayPalPayoutCore`, because `sendPayPalPayout` has TWO provider paths
    // (the Partner/OAuth flow and the legacy manual-credential flow) and only
    // one of them goes through the core. A gate on the core alone would leave
    // the Partner flow — the one live brands actually onboard onto — completely
    // unstopped, which is not a kill switch. From this point nothing but
    // in-memory work separates us from the first PayPal HTTP request.
    //
    // Fails CLOSED on throw: an unreadable stop is never permission to send.
    if (opts.beforeSend) {
      let proceed: boolean;
      try {
        proceed = await opts.beforeSend();
      } catch {
        proceed = false;
      }
      if (!proceed) {
        return {
          ok: false,
          error: PAYPAL_SEND_HALTED_ERROR,
          haltedBeforeSend: true,
        };
      }
    }

    // ── OAuth / Partner flow ────────────────────────────────────────────────
    // If the brand onboarded via the Platform Partner flow we act on their
    // behalf using our platform credentials + a PayPal-Auth-Assertion header.
    // Brand-specific client ID / secret are ignored in this path.
    if (integration.paypalFlow === "OAUTH") {
      if (
        !integration.paypalMerchantId ||
        !integration.paypalOnboardingComplete
      ) {
        return {
          ok: false,
          error: "PayPal onboarding is incomplete for this brand",
        };
      }
      const partnerResult = await sendPartnerPayout({
        merchantId: integration.paypalMerchantId,
        paymentId: input.paymentId,
        recipientEmail: input.recipientEmail,
        amount: input.amount,
        currency: input.currency,
        note: input.note,
        emailSubject: input.emailSubject,
        emailMessage: input.emailMessage,
      });
      return partnerResult;
    }

    // ── Manual flow (legacy, brand pastes their own client ID/secret) ───────
    if (!integration.paypalClientId || !integration.paypalClientSecret) {
      return { ok: false, error: "Brand hasn't connected PayPal" };
    }

    let clientId: string;
    let clientSecret: string;
    try {
      clientId = decrypt(integration.paypalClientId);
      clientSecret = decrypt(integration.paypalClientSecret);
    } catch {
      return { ok: false, error: "PayPal credentials could not be decrypted" };
    }

    return await sendPayPalPayoutCore(
      { clientId, clientSecret, live: integration.paypalLive },
      input,
      brandId,
    );
  } catch (err: unknown) {
    // Never log raw credentials — stringified errors from PayPal are already sanitized.
    console.error(
      "[paypal-payouts] Unhandled error in sendPayPalPayout:",
      err instanceof Error ? err.message : "unknown",
    );
    return { ok: false, error: "Unexpected PayPal payout error" };
  }
}

/**
 * Escrow epic (U4) — the credential shape a caller supplies directly instead
 * of a brand's own `PaymentIntegration` row. Used by the escrow
 * disbursement router (lib/escrow/disburse.ts) to send from RIPPLE'S OWN
 * PayPal app (lib/payout/platform-credentials.ts) rather than a brand's
 * connected PayPal account.
 */
export interface PayPalCredentials {
  clientId: string;
  clientSecret: string;
  live: boolean;
}

/**
 * Core single-item payout call, parameterized on ALREADY-RESOLVED
 * credentials. Shared by the brand-scoped manual flow above and
 * `sendPayPalPayoutWithCredentials` (escrow router) — identical request
 * shape/retry behavior, differing only in WHERE clientId/clientSecret/live
 * came from. `tokenCacheKey` namespaces the in-memory access-token cache
 * (brandId for the brand-scoped path; a fixed sentinel for the platform
 * path, so a real brandId can never collide with it).
 */
async function sendPayPalPayoutCore(
  creds: PayPalCredentials,
  input: PayPalPayoutInput,
  tokenCacheKey: string,
): Promise<PayPalPayoutResult> {
  const { clientId, clientSecret, live } = creds;
  const base = getPayPalBase(live);

  let token: string;
  try {
    token = await getAccessToken(tokenCacheKey, clientId, clientSecret, live);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "PayPal auth failed";
    return { ok: false, error: message };
  }

  const senderBatchId = `ripple-${input.paymentId}`;
  const requestBody = {
    sender_batch_header: {
      sender_batch_id: senderBatchId,
      email_subject: input.emailSubject ?? "You got paid!",
      email_message:
        input.emailMessage ?? "You received a payout via RippleUGC.",
    },
    items: [
      {
        recipient_type: "EMAIL",
        amount: {
          value: input.amount.toFixed(2),
          currency: input.currency,
        },
        receiver: input.recipientEmail,
        note: input.note ?? "",
        sender_item_id: input.paymentId,
      },
    ],
  };

  const result = await postPayoutWithRetry(base, token, requestBody);
  if (!result.ok) {
    return {
      ok: false,
      error: result.error,
      requestPayload: redactRequestPayload(requestBody),
      responsePayload: result.responsePayload,
    };
  }

  const batchId = result.response?.batch_header?.payout_batch_id;
  if (!batchId) {
    return {
      ok: false,
      error: "PayPal did not return a payout batch ID",
      requestPayload: redactRequestPayload(requestBody),
      responsePayload: result.responsePayload,
    };
  }

  return {
    ok: true,
    payoutBatchId: batchId,
    requestPayload: redactRequestPayload(requestBody),
    responsePayload: result.responsePayload,
  };
}

const PLATFORM_TOKEN_CACHE_KEY = "__platform__";

/**
 * Escrow epic (U4) — sends a PayPal payout from RIPPLE'S OWN PayPal app
 * instead of a brand's connected account. `credentials` comes from
 * `lib/payout/platform-credentials.ts`
 * (`PLATFORM_PAYPAL_CLIENT_ID`/`_SECRET`/`_MODE`). Never throws; same
 * structured result shape as `sendPayPalPayout`.
 */
export async function sendPayPalPayoutWithCredentials(
  credentials: PayPalCredentials,
  input: PayPalPayoutInput,
): Promise<PayPalPayoutResult> {
  try {
    return await sendPayPalPayoutCore(
      credentials,
      input,
      PLATFORM_TOKEN_CACHE_KEY,
    );
  } catch (err: unknown) {
    console.error(
      "[paypal-payouts] Unhandled error in sendPayPalPayoutWithCredentials:",
      err instanceof Error ? err.message : "unknown",
    );
    return { ok: false, error: "Unexpected PayPal payout error" };
  }
}

interface PostPayoutAttempt {
  ok: boolean;
  response?: PayPalPayoutResponse;
  responsePayload?: Record<string, unknown>;
  error?: string;
}

async function postPayoutWithRetry(
  base: string,
  token: string,
  requestBody: Record<string, unknown>,
): Promise<PostPayoutAttempt> {
  // Single retry on transient errors (timeout / 429 / 5xx).
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await postPayoutOnce(base, token, requestBody);
    if (result.ok) return result;

    const retriable =
      result.error === "PayPal request timed out" ||
      result.error === "Unable to reach PayPal" ||
      result.error?.startsWith("PayPal rate limit") ||
      result.error?.startsWith("PayPal server error");

    if (!retriable || attempt === 1) {
      return result;
    }

    const backoffMs = 500 * (attempt + 1);
    await new Promise((resolve) => setTimeout(resolve, backoffMs));
  }
  return { ok: false, error: "PayPal payout failed after retry" };
}

async function postPayoutOnce(
  base: string,
  token: string,
  requestBody: Record<string, unknown>,
): Promise<PostPayoutAttempt> {
  let res: Response;
  try {
    res = await fetch(`${base}/v1/payments/payouts`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err: unknown) {
    const name = err instanceof Error ? err.name : "";
    if (name === "TimeoutError") return { ok: false, error: "PayPal request timed out" };
    return { ok: false, error: "Unable to reach PayPal" };
  }

  let parsed: PayPalPayoutResponse | null = null;
  try {
    parsed = (await res.json()) as PayPalPayoutResponse;
  } catch {
    // Handled below
  }

  const responsePayload = (parsed ?? {}) as Record<string, unknown>;

  if (res.status === 429) {
    return { ok: false, error: "PayPal rate limit exceeded", responsePayload };
  }
  if (res.status >= 500) {
    return {
      ok: false,
      error: `PayPal server error (status ${res.status})`,
      responsePayload,
    };
  }

  if (!res.ok) {
    const detailMsg =
      parsed?.details?.[0]?.description ||
      parsed?.details?.[0]?.issue ||
      parsed?.message ||
      parsed?.name ||
      `PayPal error (status ${res.status})`;
    return { ok: false, error: detailMsg, responsePayload };
  }

  return { ok: true, response: parsed ?? undefined, responsePayload };
}

function redactRequestPayload(
  body: Record<string, unknown>,
): Record<string, unknown> {
  // The request body is safe to log (no secrets) but we redact the receiver
  // email so we don't leak PII into transaction logs.
  const clone = JSON.parse(JSON.stringify(body)) as Record<string, unknown>;
  const items = (clone.items as Array<Record<string, unknown>> | undefined) ?? [];
  for (const item of items) {
    if (typeof item.receiver === "string") {
      item.receiver = "***redacted***";
    }
  }
  return clone;
}

export interface PayPalPayoutStatus {
  status: string;
  items: unknown[];
}

/**
 * Fetches the current status of a payout batch. Returns null if the payment
 * integration is missing/disconnected or if the PayPal API call fails.
 */
export async function getPayPalPayoutStatus(
  brandId: string,
  batchId: string,
): Promise<PayPalPayoutStatus | null> {
  try {
    const integration = (await prisma.paymentIntegration.findUnique({
      where: { brandId_provider: { brandId, provider: "PAYPAL" } },
      select: {
        paypalClientId: true,
        paypalClientSecret: true,
        paypalLive: true,
        status: true,
      },
    })) as PayPalIntegrationRow | null;

    if (
      !integration ||
      integration.status !== "CONNECTED" ||
      !integration.paypalClientId ||
      !integration.paypalClientSecret
    ) {
      return null;
    }

    const clientId = decrypt(integration.paypalClientId);
    const clientSecret = decrypt(integration.paypalClientSecret);
    const live = integration.paypalLive;
    const base = getPayPalBase(live);

    const token = await getAccessToken(brandId, clientId, clientSecret, live);

    const res = await fetch(`${base}/v1/payments/payouts/${batchId}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!res.ok) return null;
    const data = (await res.json()) as {
      batch_header?: { batch_status?: string };
      items?: unknown[];
    };
    return {
      status: data.batch_header?.batch_status ?? "UNKNOWN",
      items: data.items ?? [],
    };
  } catch (err: unknown) {
    console.error(
      "[paypal-payouts] getPayPalPayoutStatus failed:",
      err instanceof Error ? err.message : "unknown",
    );
    return null;
  }
}
