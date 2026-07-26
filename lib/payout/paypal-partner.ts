/**
 * PayPal Partner / Platform Onboarding API wrapper.
 *
 * Unlike the standard PayPal client (lib/payout/paypal-client.ts), this module
 * uses OUR platform-level credentials (PAYPAL_PARTNER_CLIENT_ID / SECRET) and
 * acts on behalf of a brand-merchant identified by their `merchantIdInPayPal`.
 *
 * Docs: https://developer.paypal.com/docs/multiparty/seller-onboarding/
 *
 * Security: the platform's partner credentials are minted from env vars and
 * never returned to the brand. Individual brands never see our platform token
 * or secret. We identify the brand in API calls via the `PayPal-Auth-Assertion`
 * header — a JWT asserting "we (partner) are acting for this merchant".
 *
 * All functions return sanitized errors and never throw for expected failures.
 */
import { randomUUID } from "crypto";
import {
  classifyPayPalHttpFailure,
  classifyPayPalTransportError,
  payPalRequestId,
  PAYPAL_DUPLICATE_BATCH_ERROR,
  type PayPalSendOutcome,
} from "@/lib/payout/paypal-send-outcome";

const PAYPAL_SANDBOX_BASE = "https://api-m.sandbox.paypal.com";
const PAYPAL_LIVE_BASE = "https://api-m.paypal.com";
const REQUEST_TIMEOUT_MS = 10_000;
const TOKEN_TTL_MS = 5 * 60 * 1000;

// ─── Env helpers ────────────────────────────────────────────────────────────

export interface PartnerEnv {
  clientId: string;
  clientSecret: string;
  bnCode: string;
  partnerId: string;
}

/**
 * Returns the partner-level env vars if configured; null otherwise.
 * When null the OAuth flow is disabled and we should fall back to manual.
 */
export function getPartnerEnv(): PartnerEnv | null {
  const clientId = process.env.PAYPAL_PARTNER_CLIENT_ID;
  const clientSecret = process.env.PAYPAL_PARTNER_CLIENT_SECRET;
  const bnCode = process.env.PAYPAL_PARTNER_BN_CODE;
  const partnerId = process.env.PAYPAL_PARTNER_ID;
  if (!clientId || !clientSecret || !bnCode || !partnerId) return null;
  return { clientId, clientSecret, bnCode, partnerId };
}

export function isPartnerConfigured(): boolean {
  return getPartnerEnv() !== null;
}

export function getPartnerBase(): string {
  return process.env.PAYMENT_MODE === "live"
    ? PAYPAL_LIVE_BASE
    : PAYPAL_SANDBOX_BASE;
}

// ─── Access-token cache (platform-level, shared across brands) ──────────────

interface CachedToken {
  token: string;
  expiresAt: number;
  base: string;
}

let cachedPartnerToken: CachedToken | null = null;

interface PayPalAccessTokenResponse {
  access_token?: string;
  error?: string;
  error_description?: string;
}

/**
 * Fetches an OAuth2 access token for our platform. Cached for 5 minutes.
 * Exported for tests.
 */
export async function getPartnerAccessToken(): Promise<string> {
  const env = getPartnerEnv();
  if (!env) {
    throw new Error("PayPal Partner credentials not configured");
  }
  const base = getPartnerBase();
  if (
    cachedPartnerToken &&
    cachedPartnerToken.base === base &&
    cachedPartnerToken.expiresAt > Date.now()
  ) {
    return cachedPartnerToken.token;
  }

  const basicAuth = Buffer.from(
    `${env.clientId}:${env.clientSecret}`,
  ).toString("base64");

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
    if (name === "TimeoutError") throw new Error("PayPal request timed out");
    throw new Error("Unable to reach PayPal");
  }

  let parsed: PayPalAccessTokenResponse | null = null;
  try {
    parsed = (await res.json()) as PayPalAccessTokenResponse;
  } catch {
    // handled below
  }

  if (!res.ok || !parsed?.access_token) {
    const message =
      parsed?.error_description ||
      parsed?.error ||
      `PayPal partner auth failed (status ${res.status})`;
    throw new Error(message);
  }

  cachedPartnerToken = {
    token: parsed.access_token,
    expiresAt: Date.now() + TOKEN_TTL_MS,
    base,
  };
  return parsed.access_token;
}

/** Reset the cached token — used by tests. */
export function resetPartnerTokenCache(): void {
  cachedPartnerToken = null;
}

// ─── PayPal-Auth-Assertion header ───────────────────────────────────────────

/**
 * Builds the `PayPal-Auth-Assertion` JWT header.
 *
 * Format: base64url(header).base64url(payload).
 * The signature is intentionally empty (per PayPal docs — they identify the
 * partner via the platform access token in the Authorization header).
 */
export function buildAuthAssertion(merchantId: string): string {
  const env = getPartnerEnv();
  if (!env) throw new Error("PayPal Partner credentials not configured");
  const header = { alg: "none" };
  const payload = { iss: env.clientId, payer_id: merchantId };
  const encode = (obj: unknown): string =>
    Buffer.from(JSON.stringify(obj))
      .toString("base64")
      .replace(/=/g, "")
      .replace(/\+/g, "-")
      .replace(/\//g, "_");
  return `${encode(header)}.${encode(payload)}.`;
}

// ─── Partner Referrals — create an onboarding URL for a brand ───────────────

export interface CreatePartnerReferralParams {
  brandId: string;
  brandEmail: string;
  returnUrl: string;
}

export interface CreatePartnerReferralResult {
  actionUrl: string;
  partnerReferralId: string;
}

interface PartnerReferralResponse {
  links?: Array<{ href: string; rel: string; method?: string }>;
  partner_referral_id?: string;
  name?: string;
  message?: string;
  details?: Array<{ issue?: string; description?: string }>;
}

/**
 * Creates a Partner Referral and returns the `action_url` the brand should be
 * redirected to. PayPal hosts the onboarding UI at that URL; on completion
 * it will redirect the brand back to `returnUrl` with query params including
 * `merchantIdInPayPal`, `permissionsGranted`, and `consentStatus`.
 */
export async function createPartnerReferral(
  params: CreatePartnerReferralParams,
): Promise<CreatePartnerReferralResult> {
  const env = getPartnerEnv();
  if (!env) throw new Error("PayPal Partner credentials not configured");

  const token = await getPartnerAccessToken();
  const base = getPartnerBase();

  const body = {
    tracking_id: params.brandId,
    partner_config_override: {
      return_url: params.returnUrl,
      return_url_description:
        "Return to RippleUGC to finish connecting your PayPal account.",
    },
    operations: [
      {
        operation: "API_INTEGRATION",
        api_integration_preference: {
          rest_api_integration: {
            integration_method: "PAYPAL",
            integration_type: "THIRD_PARTY",
            third_party_details: {
              features: ["PAYOUT", "REFUND", "PARTNER_FEE"],
            },
          },
        },
      },
    ],
    products: ["EXPRESS_CHECKOUT"],
    legal_consents: [{ type: "SHARE_DATA_CONSENT", granted: true }],
    partner_referral_email_template: null,
    // PayPal recommends providing a unique client context for idempotency.
  };

  let res: Response;
  try {
    res = await fetch(`${base}/v2/customer/partner-referrals`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "PayPal-Partner-Attribution-Id": env.bnCode,
        "PayPal-Request-Id": randomUUID(),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err: unknown) {
    const name = err instanceof Error ? err.name : "";
    if (name === "TimeoutError") throw new Error("PayPal request timed out");
    throw new Error("Unable to reach PayPal");
  }

  let parsed: PartnerReferralResponse | null = null;
  try {
    parsed = (await res.json()) as PartnerReferralResponse;
  } catch {
    // handled below
  }

  if (!res.ok || !parsed) {
    const detailMsg =
      parsed?.details?.[0]?.description ||
      parsed?.details?.[0]?.issue ||
      parsed?.message ||
      parsed?.name ||
      `PayPal partner referral failed (status ${res.status})`;
    throw new Error(detailMsg);
  }

  const actionLink = parsed.links?.find((l) => l.rel === "action_url");
  if (!actionLink?.href) {
    throw new Error("PayPal did not return a partner referral action URL");
  }

  // PayPal may embed the referral ID in the self link or the response body.
  const selfLink = parsed.links?.find((l) => l.rel === "self");
  const partnerReferralId =
    parsed.partner_referral_id ||
    extractReferralIdFromLink(selfLink?.href) ||
    "unknown";

  return { actionUrl: actionLink.href, partnerReferralId };
}

function extractReferralIdFromLink(link?: string): string | null {
  if (!link) return null;
  const match = link.match(/partner-referrals\/([A-Za-z0-9_-]+)/);
  return match ? match[1]! : null;
}

// ─── Merchant status ────────────────────────────────────────────────────────

export interface MerchantStatus {
  merchantId: string;
  payments_receivable: boolean;
  primary_email_confirmed: boolean;
  oauth_integrations: Array<{ integration_type: string; scopes: string[] }>;
}

interface MerchantStatusResponse {
  merchant_id?: string;
  payments_receivable?: boolean;
  primary_email_confirmed?: boolean;
  oauth_integrations?: Array<{
    integration_type?: string;
    oauth_third_party?: Array<{ scopes?: string[] }>;
  }>;
  name?: string;
  message?: string;
}

/**
 * Fetches the merchant integration status from PayPal — used to verify the
 * brand granted us payout permissions after the onboarding flow completes.
 */
export async function getMerchantStatus(
  merchantId: string,
): Promise<MerchantStatus> {
  const env = getPartnerEnv();
  if (!env) throw new Error("PayPal Partner credentials not configured");

  const token = await getPartnerAccessToken();
  const base = getPartnerBase();

  let res: Response;
  try {
    res = await fetch(
      `${base}/v1/customer/partners/${env.partnerId}/merchant-integrations/${merchantId}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          "PayPal-Partner-Attribution-Id": env.bnCode,
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
  } catch (err: unknown) {
    const name = err instanceof Error ? err.name : "";
    if (name === "TimeoutError") throw new Error("PayPal request timed out");
    throw new Error("Unable to reach PayPal");
  }

  let parsed: MerchantStatusResponse | null = null;
  try {
    parsed = (await res.json()) as MerchantStatusResponse;
  } catch {
    // handled below
  }

  if (!res.ok || !parsed) {
    const msg =
      parsed?.message ||
      parsed?.name ||
      `PayPal merchant status fetch failed (status ${res.status})`;
    throw new Error(msg);
  }

  const integrations = (parsed.oauth_integrations ?? []).map((i) => ({
    integration_type: i.integration_type ?? "unknown",
    scopes: (i.oauth_third_party ?? []).flatMap((o) => o.scopes ?? []),
  }));

  return {
    merchantId: parsed.merchant_id ?? merchantId,
    payments_receivable: parsed.payments_receivable === true,
    primary_email_confirmed: parsed.primary_email_confirmed === true,
    oauth_integrations: integrations,
  };
}

// ─── Send payout on behalf of a brand merchant ──────────────────────────────

export interface PartnerPayoutInput {
  merchantId: string;
  paymentId: string;
  recipientEmail: string;
  amount: number;
  currency?: "USD";
  note?: string;
  emailSubject?: string;
  emailMessage?: string;
}

export type PartnerPayoutResult =
  | {
      ok: true;
      payoutBatchId: string;
      requestPayload?: Record<string, unknown>;
      responsePayload?: Record<string, unknown>;
      sendOutcome?: PayPalSendOutcome;
    }
  | {
      ok: false;
      error: string;
      requestPayload?: Record<string, unknown>;
      responsePayload?: Record<string, unknown>;
      /**
       * Whether the money's fate is actually known — see
       * lib/payout/paypal-send-outcome.ts. The Partner flow is the one live
       * brands onboard onto, and it is a SINGLE POST with no retry, so an
       * unclassified `ok:false` here was the same re-credit hazard as the
       * platform client's: a timeout marked the row FAILED for money that had
       * already left.
       */
      sendOutcome?: PayPalSendOutcome;
    };

interface PayPalPayoutResponse {
  batch_header?: {
    payout_batch_id?: string;
    batch_status?: string;
  };
  name?: string;
  message?: string;
  details?: Array<{ issue?: string; description?: string }>;
}

/**
 * Sends a PayPal payout on behalf of a brand merchant via the Partner flow.
 * Uses our platform access token + PayPal-Auth-Assertion header to act for
 * the brand. Never throws — errors are returned as `{ ok: false, error }`.
 */
export async function sendPartnerPayout(
  params: PartnerPayoutInput,
): Promise<PartnerPayoutResult> {
  const env = getPartnerEnv();
  if (!env) {
    return {
      ok: false,
      error: "PayPal Partner credentials not configured",
      sendOutcome: "REJECTED",
    };
  }

  let token: string;
  try {
    token = await getPartnerAccessToken();
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "PayPal partner auth failed";
    // The OAuth token call, not the payout POST — nothing was sent.
    return { ok: false, error: message, sendOutcome: "REJECTED" };
  }

  const base = getPartnerBase();
  const currency = params.currency ?? "USD";
  const senderBatchId = `ripple-${params.paymentId}`;
  const requestBody = {
    sender_batch_header: {
      sender_batch_id: senderBatchId,
      email_subject: params.emailSubject ?? "You got paid!",
      email_message:
        params.emailMessage ?? "You received a payout via RippleUGC.",
    },
    items: [
      {
        recipient_type: "EMAIL",
        amount: { value: params.amount.toFixed(2), currency },
        receiver: params.recipientEmail,
        note: params.note ?? "",
        sender_item_id: params.paymentId,
      },
    ],
  };

  let authAssertion: string;
  try {
    authAssertion = buildAuthAssertion(params.merchantId);
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Failed to build auth assertion";
    // Thrown before the POST — nothing was sent.
    return { ok: false, error: message, sendOutcome: "REJECTED" };
  }

  let res: Response;
  try {
    res = await fetch(`${base}/v1/payments/payouts`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "PayPal-Partner-Attribution-Id": env.bnCode,
        "PayPal-Auth-Assertion": authAssertion,
        // Transport-level idempotency, derived deterministically from the
        // paymentId (same seed as sender_batch_id) so a re-drive of this exact
        // payment is the SAME request to PayPal, not a second payout.
        "PayPal-Request-Id": payPalRequestId(params.paymentId),
      },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err: unknown) {
    // Timeout or connection failure AFTER the request may have been accepted.
    const { outcome, error } = classifyPayPalTransportError(err);
    return { ok: false, error, sendOutcome: outcome };
  }

  let parsed: PayPalPayoutResponse | null = null;
  try {
    parsed = (await res.json()) as PayPalPayoutResponse;
  } catch {
    // handled below
  }

  const responsePayload = (parsed ?? {}) as Record<string, unknown>;
  const redactedRequest = redactPartnerRequest(requestBody);

  if (!res.ok) {
    const sendOutcome = classifyPayPalHttpFailure({
      status: res.status,
      body: parsed,
    });
    const detailMsg =
      sendOutcome === "DUPLICATE"
        ? PAYPAL_DUPLICATE_BATCH_ERROR
        : parsed?.details?.[0]?.description ||
          parsed?.details?.[0]?.issue ||
          parsed?.message ||
          parsed?.name ||
          `PayPal error (status ${res.status})`;
    return {
      ok: false,
      error: detailMsg,
      requestPayload: redactedRequest,
      responsePayload,
      sendOutcome,
    };
  }

  const batchId = parsed?.batch_header?.payout_batch_id;
  if (!batchId) {
    return {
      ok: false,
      error: "PayPal did not return a payout batch ID",
      requestPayload: redactedRequest,
      responsePayload,
      // 2xx with an unreadable body: PayPal accepted the batch, we just cannot
      // read its id. Never revert this.
      sendOutcome: "INDETERMINATE",
    };
  }

  return {
    ok: true,
    payoutBatchId: batchId,
    requestPayload: redactedRequest,
    responsePayload,
    sendOutcome: "ACCEPTED",
  };
}

function redactPartnerRequest(
  body: Record<string, unknown>,
): Record<string, unknown> {
  const clone = JSON.parse(JSON.stringify(body)) as Record<string, unknown>;
  const items = (clone.items as Array<Record<string, unknown>> | undefined) ?? [];
  for (const item of items) {
    if (typeof item.receiver === "string") {
      item.receiver = "***redacted***";
    }
  }
  return clone;
}
