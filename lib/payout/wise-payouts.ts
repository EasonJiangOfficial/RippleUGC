/**
 * Wise Business API payout wrapper.
 *
 * Implements the 4-step Wise transfer flow:
 *   1. Create (or look up) recipient account
 *   2. Create a quote
 *   3. Create a transfer
 *   4. Fund the transfer (type=BALANCE)
 *
 * Sandbox-first: live endpoints are only used when PAYMENT_MODE=live AND the
 * brand's integration is marked live. Otherwise all traffic goes to the Wise
 * sandbox (api.sandbox.transferwise.tech). Note that Wise sandbox accounts
 * cannot make real transfers — the sandbox is for API integration testing only.
 *
 * Security constraints:
 *   - Never log the decrypted apiToken
 *   - Never log creator emails
 *   - All network errors are caught; this module never throws — always returns
 *     a structured { ok, error } result
 */
import crypto from "crypto";
import { decrypt } from "@/lib/encrypt";
import { prisma } from "@/lib/prisma";
import { wiseGetBalances, sumAvailableBalance } from "@/lib/payout/wise-client";

const WISE_SANDBOX_BASE = "https://api.sandbox.transferwise.tech";
const WISE_LIVE_BASE = "https://api.wise.com";
const REQUEST_TIMEOUT_MS = 10_000;

function getWiseBase(live: boolean): string {
  const appIsLive = process.env.PAYMENT_MODE === "live";
  return live && appIsLive ? WISE_LIVE_BASE : WISE_SANDBOX_BASE;
}

export interface WisePayoutInput {
  paymentId: string;
  recipientEmail: string;
  recipientWiseLink?: string;
  recipientName: string;
  amount: number;
  currency: "USD";
  reference?: string;
}

export interface WisePayoutResult {
  ok: boolean;
  transferId?: number;
  quoteId?: string;
  recipientId?: number;
  error?: string;
}

interface WiseRecipient {
  id: number;
  accountHolderName?: string;
  currency?: string;
}

interface WiseQuote {
  id: string;
  paymentOptions?: Array<{ disabled?: boolean; fee?: { total?: number } }>;
}

interface WiseTransfer {
  id: number;
  status?: string;
  customerTransactionId?: string;
}

interface WiseErrorPayload {
  errors?: Array<{ code?: string; message?: string }>;
  errorCode?: string;
  message?: string;
}

function extractWiseError(body: unknown, fallback: string): string {
  if (body && typeof body === "object") {
    const payload = body as WiseErrorPayload;
    if (Array.isArray(payload.errors) && payload.errors.length > 0) {
      const first = payload.errors[0];
      return first.message ?? first.code ?? fallback;
    }
    if (typeof payload.message === "string" && payload.message.length > 0) {
      return payload.message;
    }
    if (typeof payload.errorCode === "string") {
      return payload.errorCode;
    }
  }
  return fallback;
}

async function wiseFetch(
  url: string,
  token: string,
  init: RequestInit,
): Promise<{ ok: boolean; status: number; body: unknown }> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(init.headers ?? {}),
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err: unknown) {
    const timedOut = err instanceof Error && err.name === "TimeoutError";
    return {
      ok: false,
      status: 0,
      body: { message: timedOut ? "Wise request timed out" : "Unable to reach Wise" },
    };
  }

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  return { ok: res.ok, status: res.status, body };
}

/**
 * Generates a deterministic UUID v4-shaped string from a payment ID so that
 * retries of the same payout do not create duplicate transfers in Wise.
 */
function customerTransactionIdFor(paymentId: string): string {
  const hash = crypto.createHash("sha256").update(paymentId).digest("hex");
  // Force UUID v4 variant markers: version 4 (xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx)
  const p1 = hash.slice(0, 8);
  const p2 = hash.slice(8, 12);
  const p3 = "4" + hash.slice(13, 16);
  const yHexRaw = parseInt(hash.slice(16, 17), 16);
  const yHex = ((yHexRaw & 0x3) | 0x8).toString(16);
  const p4 = yHex + hash.slice(17, 20);
  const p5 = hash.slice(20, 32);
  return `${p1}-${p2}-${p3}-${p4}-${p5}`;
}

interface LoadedIntegration {
  token: string;
  profileId: number;
  live: boolean;
}

async function loadWiseIntegration(
  brandId: string,
): Promise<{ ok: true; value: LoadedIntegration } | { ok: false; error: string }> {
  const integration = await prisma.paymentIntegration.findFirst({
    where: { brandId, provider: "WISE", status: "CONNECTED" },
    select: {
      wiseApiToken: true,
      wiseProfileId: true,
      wiseLive: true,
    },
  });

  if (!integration || !integration.wiseApiToken || !integration.wiseProfileId) {
    return { ok: false, error: "Brand hasn't connected Wise" };
  }

  let token: string;
  try {
    token = decrypt(integration.wiseApiToken);
  } catch {
    return { ok: false, error: "Wise credentials are corrupted. Reconnect Wise" };
  }

  return {
    ok: true,
    value: {
      token,
      profileId: integration.wiseProfileId,
      live: integration.wiseLive,
    },
  };
}

async function createRecipient(
  base: string,
  token: string,
  profileId: number,
  input: WisePayoutInput,
): Promise<{ ok: true; id: number } | { ok: false; error: string }> {
  const { ok, body } = await wiseFetch(`${base}/v1/accounts`, token, {
    method: "POST",
    body: JSON.stringify({
      currency: input.currency,
      type: "email",
      profile: profileId,
      accountHolderName: input.recipientName,
      details: { email: input.recipientEmail },
    }),
  });

  if (!ok) {
    return { ok: false, error: extractWiseError(body, "Failed to create Wise recipient") };
  }

  const recipient = body as WiseRecipient | null;
  if (!recipient || typeof recipient.id !== "number") {
    return { ok: false, error: "Wise returned no recipient ID" };
  }
  return { ok: true, id: recipient.id };
}

async function createQuote(
  base: string,
  token: string,
  profileId: number,
  amount: number,
  currency: "USD",
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const { ok, body } = await wiseFetch(
    `${base}/v3/profiles/${profileId}/quotes`,
    token,
    {
      method: "POST",
      body: JSON.stringify({
        sourceCurrency: currency,
        targetCurrency: currency,
        sourceAmount: amount,
        payOut: "BALANCE",
      }),
    },
  );

  if (!ok) {
    return { ok: false, error: extractWiseError(body, "Failed to create Wise quote") };
  }
  const quote = body as WiseQuote | null;
  if (!quote || typeof quote.id !== "string") {
    return { ok: false, error: "Wise returned no quote ID" };
  }
  return { ok: true, id: quote.id };
}

async function createTransfer(
  base: string,
  token: string,
  recipientId: number,
  quoteId: string,
  paymentId: string,
): Promise<
  | { ok: true; id: number }
  | { ok: false; error: string; quoteExpired?: boolean }
> {
  const reference = `RippleUGC-${paymentId.slice(0, 8)}`;
  const { ok, status, body } = await wiseFetch(`${base}/v1/transfers`, token, {
    method: "POST",
    body: JSON.stringify({
      targetAccount: recipientId,
      quoteUuid: quoteId,
      customerTransactionId: customerTransactionIdFor(paymentId),
      details: {
        reference,
        transferPurpose: "verification.transfers.purpose.other",
      },
    }),
  });

  if (!ok) {
    const msg = extractWiseError(body, "Failed to create Wise transfer");
    const expired =
      status === 422 &&
      /quote/i.test(msg) &&
      /(expired|invalid|not.?found)/i.test(msg);
    return { ok: false, error: msg, quoteExpired: expired };
  }

  const transfer = body as WiseTransfer | null;
  if (!transfer || typeof transfer.id !== "number") {
    return { ok: false, error: "Wise returned no transfer ID" };
  }
  return { ok: true, id: transfer.id };
}

async function fundTransfer(
  base: string,
  token: string,
  profileId: number,
  transferId: number,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const { ok, body } = await wiseFetch(
    `${base}/v3/profiles/${profileId}/transfers/${transferId}/payments`,
    token,
    {
      method: "POST",
      body: JSON.stringify({ type: "BALANCE" }),
    },
  );

  if (!ok) {
    return { ok: false, error: extractWiseError(body, "Failed to fund Wise transfer") };
  }
  return { ok: true };
}

export interface SendWisePayoutOptions {
  /**
   * Codex F3(a) — invoked with the Wise transferId the INSTANT the transfer is
   * created and BEFORE it is funded. The caller persists `providerPayoutId =
   * transferId` here so a worker kill (or a persist throw) in the ~40s create→fund
   * window leaves a SENT row that is still RECOVERABLE — the webhook/track backstop
   * join on providerPayoutId. Creation is idempotent via the deterministic
   * customerTransactionId, so a retry never doubles the transfer. If this hook
   * THROWS, funding is skipped and the result carries the transferId (ok:false) so
   * the caller can still persist it; it is never swallowed silently.
   */
  onTransferCreated?: (transferId: number) => Promise<void>;
}

/**
 * Executes the full Wise payout flow for a given Payment.
 *
 * Never throws. Returns a structured result. On "quote expired" errors during
 * transfer creation, the quote is regenerated once and the transfer is retried.
 */
export async function sendWisePayout(
  brandId: string,
  input: WisePayoutInput,
  opts: SendWisePayoutOptions = {},
): Promise<WisePayoutResult> {
  try {
    const loaded = await loadWiseIntegration(brandId);
    if (!loaded.ok) return { ok: false, error: loaded.error };

    const { token, profileId, live } = loaded.value;
    const base = getWiseBase(live);

    // Step 1 — recipient
    const recipient = await createRecipient(base, token, profileId, input);
    if (!recipient.ok) return { ok: false, error: recipient.error };

    // Step 2 — quote
    const quote = await createQuote(base, token, profileId, input.amount, input.currency);
    if (!quote.ok) return { ok: false, error: quote.error };

    // Step 3 — transfer (with one retry on quote expiration)
    let transfer = await createTransfer(base, token, recipient.id, quote.id, input.paymentId);
    let activeQuoteId = quote.id;

    if (!transfer.ok && transfer.quoteExpired) {
      const requote = await createQuote(base, token, profileId, input.amount, input.currency);
      if (!requote.ok) return { ok: false, error: requote.error };
      activeQuoteId = requote.id;
      transfer = await createTransfer(base, token, recipient.id, requote.id, input.paymentId);
    }

    if (!transfer.ok) return { ok: false, error: transfer.error };

    // Codex F3(a): persist the transferId NOW — before funding. If the caller's
    // persist throws, do NOT fund (an unfunded transfer harmlessly expires); return
    // the transferId on the failure so the caller can still record it and the row
    // stays recoverable rather than becoming an invisible SENT/null-id strand.
    if (opts.onTransferCreated) {
      try {
        await opts.onTransferCreated(transfer.id);
      } catch (hookErr: unknown) {
        const msg =
          hookErr instanceof Error
            ? hookErr.message
            : "Failed to persist Wise transferId before funding";
        return {
          ok: false,
          error: msg,
          transferId: transfer.id,
          quoteId: activeQuoteId,
          recipientId: recipient.id,
        };
      }
    }

    // Step 4 — fund
    const funded = await fundTransfer(base, token, profileId, transfer.id);
    if (!funded.ok) {
      return {
        ok: false,
        error: funded.error,
        transferId: transfer.id,
        quoteId: activeQuoteId,
        recipientId: recipient.id,
      };
    }

    return {
      ok: true,
      transferId: transfer.id,
      quoteId: activeQuoteId,
      recipientId: recipient.id,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Unknown Wise payout error";
    return { ok: false, error: msg };
  }
}

/**
 * Batch pre-flight: the brand's AVAILABLE Wise balance in the given currency.
 *
 * Reuses the SAME integration loader (token/profile/live) as the payout flow, then
 * hits the v4 balances endpoint. Returns a structured result — the batch job uses
 * this to decide, all-or-nothing, whether to send the whole cycle: if the balance
 * is short (or unknown), it sends NOTHING and alerts the brand to top up. Never
 * throws.
 */
export async function getWiseAvailableBalance(
  brandId: string,
  currency: "USD",
): Promise<{ ok: true; availableUsd: number } | { ok: false; error: string }> {
  try {
    const loaded = await loadWiseIntegration(brandId);
    if (!loaded.ok) return { ok: false, error: loaded.error };

    const { token, profileId, live } = loaded.value;
    const balances = await wiseGetBalances(token, live, profileId);
    if (balances === null) {
      return { ok: false, error: "Unable to read Wise balance" };
    }
    return { ok: true, availableUsd: sumAvailableBalance(balances, currency) };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Unknown Wise balance error";
    return { ok: false, error: msg };
  }
}

/**
 * Fetches the current state of a Wise transfer. Used for reconciliation.
 * Returns null on error so the caller can fall back gracefully.
 */
export async function getWiseTransferStatus(
  brandId: string,
  transferId: number,
): Promise<{ status: string } | null> {
  try {
    const loaded = await loadWiseIntegration(brandId);
    if (!loaded.ok) return null;

    const { token, live } = loaded.value;
    const base = getWiseBase(live);

    const { ok, body } = await wiseFetch(`${base}/v1/transfers/${transferId}`, token, {
      method: "GET",
    });

    if (!ok) return null;
    const transfer = body as WiseTransfer | null;
    if (!transfer || typeof transfer.status !== "string") return null;
    return { status: transfer.status };
  } catch {
    return null;
  }
}
