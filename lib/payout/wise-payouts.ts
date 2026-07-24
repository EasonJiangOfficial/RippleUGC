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

/**
 * Codex G3(F4) — classification of the FUNDING step outcome, so callers can tell a
 * definitively-rejected funding (money did NOT move → mark FAILED) apart from an
 * indeterminate one (a network error/timeout after the transfer was created → we
 * do NOT know whether Wise moved the money → leave the row SENT for reconciliation).
 *   - "COMPLETED"  — Wise confirmed the funding (or a clean 2xx with no rejecting
 *                    status, back-compat with void-body funding responses).
 *   - "REJECTED"   — Wise returned an explicit non-COMPLETED business status
 *                    (e.g. REJECTED / transfer.insufficient_funds). Definitive.
 *   - "AMBIGUOUS"  — network error/timeout/5xx/unparseable body: outcome unknown.
 * Only present when funding was attempted (a transfer was created).
 */
export type WiseFundingOutcome = "COMPLETED" | "REJECTED" | "AMBIGUOUS";

/** The environment a Wise send actually executed against (spec 3.5, S4). */
export type WiseProviderEnvironment = "SANDBOX" | "LIVE";

export interface WisePayoutResult {
  ok: boolean;
  transferId?: number;
  quoteId?: string;
  recipientId?: number;
  error?: string;
  /** G3(F4): funding-step classification. Absent when no transfer was created. */
  fundingOutcome?: WiseFundingOutcome;
  /** G3(F4): Wise `errorCode` on a definitive funding REJECTED (e.g.
   *  "transfer.insufficient_funds"). Absent otherwise. */
  errorCode?: string;
  /**
   * Spec 3.5 (S4): the environment this send actually executed against — SANDBOX unless
   * BOTH the brand integration is live AND `PAYMENT_MODE=live`. The caller persists it as
   * the IMMUTABLE `providerEnvironment` on the Payment/PaymentTransaction so a sandbox
   * result can never flip a live obligation and reconciliation polls by the right env.
   * Present on every outcome after the integration loads; absent on the early
   * not-connected / non-USD guards (no environment was chosen).
   */
  providerEnvironment?: WiseProviderEnvironment;
  /**
   * Spec 3.1/§5: the FINAL `wiseAllSendsEnabled` gate (passed via `beforeFund`) flipped
   * OFF between transfer-create and fund, so funding was DELIBERATELY skipped. The
   * transfer WAS created and its id is surfaced (`transferId`), so the caller leaves the
   * row SENT + id for reconciliation — distinct from an AMBIGUOUS network failure.
   */
  haltedBeforeFund?: boolean;
}

interface WiseRecipient {
  id: number;
  accountHolderName?: string;
  currency?: string;
}

interface WiseQuote {
  id: string;
  paymentOptions?: Array<{
    payIn?: string;
    payOut?: string;
    disabled?: boolean;
    disabledReason?: { code?: string; message?: string };
    fee?: { total?: number };
  }>;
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

interface LoadWiseIntegrationOptions {
  /**
   * Codex G7(F13): allow loading a soft-DISCONNECTED-but-still-credentialed Wise
   * integration for READ-ONLY reconciliation. A soft-disconnect (DELETE
   * /api/brand/integrations/wise) flips status → DISCONNECTED but RETAINS the
   * encrypted creds, so a transfer created while CONNECTED can still be polled.
   * ONLY getWiseTransferStatus (read) sets this. SEND paths must NEVER set it — a
   * disconnected brand must not be able to move money.
   */
  allowDisconnectedReadOnly?: boolean;
}

async function loadWiseIntegration(
  brandId: string,
  opts: LoadWiseIntegrationOptions = {},
): Promise<{ ok: true; value: LoadedIntegration } | { ok: false; error: string }> {
  const integration = await prisma.paymentIntegration.findFirst({
    where: {
      brandId,
      provider: "WISE",
      // Read-only reconciliation may run against a soft-disconnected integration
      // (creds retained); every SEND path requires CONNECTED.
      status: opts.allowDisconnectedReadOnly
        ? { in: ["CONNECTED", "DISCONNECTED"] }
        : "CONNECTED",
    },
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
        // F12: pin the pay-IN to BALANCE too (we later fund the transfer from BALANCE).
        // Without it Wise defaults `preferredPayIn` to BANK_TRANSFER, so the quote's
        // headline payment option is a bank-debit option — a robustness nit (settlement
        // still uses the real BALANCE pay-in, so no wrong fee is charged) that also lets
        // us assert below that the BALANCE→BALANCE option is actually available.
        preferredPayIn: "BALANCE",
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
  // F12: assert a NON-disabled BALANCE→BALANCE payment option exists before we hand this
  // quote to createTransfer. If Wise has disabled BALANCE pay-in (e.g. balance frozen,
  // unsupported corridor), fail CLEANLY here rather than creating a transfer that can
  // only fail at the fund step. Tolerate an absent paymentOptions array (older API
  // shape) — the fund step still parses a real REJECTED there.
  if (Array.isArray(quote.paymentOptions)) {
    const balanceOption = quote.paymentOptions.find(
      (o) => o.payIn === "BALANCE" && o.payOut === "BALANCE",
    );
    if (balanceOption && balanceOption.disabled === true) {
      return {
        ok: false,
        error: `Wise BALANCE pay-in is disabled for this quote${
          balanceOption.disabledReason?.message
            ? ` (${balanceOption.disabledReason.message})`
            : ""
        } — cannot fund from balance`,
      };
    }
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

interface WiseFundResponse {
  type?: string;
  status?: string;
  errorCode?: string;
}

type FundTransferOutcome =
  | { ok: true; definitive: true; status: "COMPLETED" }
  | {
      ok: false;
      definitive: boolean;
      status?: string;
      errorCode?: string;
      error: string;
    };

/**
 * Fund a created Wise transfer from the brand's BALANCE and PARSE the outcome.
 *
 * Codex G3(F4): the Wise fund endpoint returns HTTP 200/201 EVEN when funding is
 * REJECTED — the real outcome is in the body's `status` field, e.g.
 * `{ type:"BALANCE", status:"REJECTED", errorCode:"transfer.insufficient_funds" }`.
 * Treating any 2xx as success (the old behaviour) marked an insufficient-balance
 * rejection SENT and told the creator "on the way" with $0 moved. We now classify:
 *   - explicit `status === "COMPLETED"` → success.
 *   - explicit non-COMPLETED business status (REJECTED, …) → DEFINITIVE failure,
 *     carrying the Wise errorCode.
 *   - a clean 2xx with a parseable body and NO rejecting status → success
 *     (back-compat with Wise's void/`{}` funding responses).
 *   - anything else (network error/timeout → httpStatus 0, a 4xx/5xx we cannot
 *     classify, or an unparseable/null body) → AMBIGUOUS: we do not know whether
 *     the money moved, so the caller leaves the row SENT for the reconciler.
 */
async function fundTransfer(
  base: string,
  token: string,
  profileId: number,
  transferId: number,
): Promise<FundTransferOutcome> {
  const { ok, body } = await wiseFetch(
    `${base}/v3/profiles/${profileId}/transfers/${transferId}/payments`,
    token,
    {
      method: "POST",
      body: JSON.stringify({ type: "BALANCE" }),
    },
  );

  const parsed =
    body && typeof body === "object" ? (body as WiseFundResponse) : null;
  const bizStatus =
    typeof parsed?.status === "string" && parsed.status.length > 0
      ? parsed.status
      : undefined;

  // An explicit business status is Wise telling us the funding outcome directly,
  // independent of the HTTP envelope.
  if (bizStatus === "COMPLETED") {
    return { ok: true, definitive: true, status: "COMPLETED" };
  }
  if (bizStatus !== undefined) {
    return {
      ok: false,
      definitive: true,
      status: bizStatus,
      errorCode:
        typeof parsed?.errorCode === "string" ? parsed.errorCode : undefined,
      error: extractWiseError(body, `Wise funding ${bizStatus}`),
    };
  }

  // No explicit status. A clean HTTP 2xx with a parseable (object) body is a
  // success under Wise's void/`{}` funding responses (back-compat).
  if (ok && parsed) {
    return { ok: true, definitive: true, status: "COMPLETED" };
  }

  // Network error/timeout (httpStatus 0), a 4xx/5xx we cannot classify, or an
  // unparseable body: INDETERMINATE. Distinct from a definitive rejection.
  return {
    ok: false,
    definitive: false,
    error: extractWiseError(body, "Wise funding outcome indeterminate"),
  };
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
   *
   * Spec 3.5: the second argument is the environment the transfer executed against
   * (SANDBOX|LIVE) so the caller can stamp the IMMUTABLE `providerEnvironment` at
   * create time. Older 1-arg callbacks remain compatible.
   */
  onTransferCreated?: (
    transferId: number,
    environment: WiseProviderEnvironment,
  ) => Promise<void>;
  /**
   * Spec 3.1/§5 — the FINAL emergency-stop gate (`wiseAllSendsEnabled`, read FRESH),
   * re-checked immediately BEFORE funding. Return `false` to ABORT funding: the transfer
   * was already created and its id persisted via `onTransferCreated`, so the row is left
   * SENT for reconciliation and the result carries `haltedBeforeFund:true`. A throwing
   * gate FAILS CLOSED (treated as `false`) — a broken kill switch must never fund.
   */
  beforeFund?: () => Promise<boolean>;
}

/**
 * Escrow epic (U4) — the credential shape a caller supplies directly instead
 * of the brand's own `PaymentIntegration` row. Used by the escrow
 * disbursement router (lib/escrow/disburse.ts) to send from RIPPLE'S OWN
 * Wise Business profile (lib/payout/platform-credentials.ts) rather than a
 * brand's connected Wise account.
 */
export interface WiseCredentials {
  token: string;
  profileId: number;
  live: boolean;
}

/**
 * Core payout flow, parameterized on ALREADY-RESOLVED credentials. Shared by
 * both `sendWisePayout` (brand's own integration, looked up by brandId) and
 * `sendWisePayoutWithCredentials` (escrow router, Ripple's own platform
 * credentials) — the ONLY difference between a brand-scoped send and an
 * escrow platform send is WHERE the token/profileId/live came from; every
 * other step (recipient/quote/transfer/fund, quote-expiry retry, the
 * onTransferCreated/beforeFund hooks) is identical.
 */
async function sendWisePayoutCore(
  creds: WiseCredentials,
  input: WisePayoutInput,
  opts: SendWisePayoutOptions,
): Promise<WisePayoutResult> {
  try {
    // Spec 6 (invariant 3, S3): USD-only. Reject a non-USD currency BEFORE any provider
    // call — the manual `POST /api/brand/payments` currency-spoof (100,000 JPY sent as
    // USD) must never reach Wise. `input.currency` is typed "USD", but a runtime caller
    // (bypassing the type) could pass anything, so this is a real defense-in-depth guard.
    if ((input.currency as string) !== "USD") {
      return {
        ok: false,
        error: `Unsupported Wise payout currency "${input.currency}" — only USD is supported`,
      };
    }

    const { token, profileId, live } = creds;
    const base = getWiseBase(live);
    // Spec 3.5 (S4): the ACTUAL environment this send runs against — LIVE only when the
    // brand is live AND the app is live (getWiseBase's exact rule), else SANDBOX. Stamped
    // immutably by the caller so a sandbox result can never flip a live obligation.
    const providerEnvironment: WiseProviderEnvironment =
      base === WISE_LIVE_BASE ? "LIVE" : "SANDBOX";

    // Step 1 — recipient
    const recipient = await createRecipient(base, token, profileId, input);
    if (!recipient.ok)
      return { ok: false, error: recipient.error, providerEnvironment };

    // Step 2 — quote
    const quote = await createQuote(base, token, profileId, input.amount, input.currency);
    if (!quote.ok) return { ok: false, error: quote.error, providerEnvironment };

    // Step 3 — transfer (with one retry on quote expiration)
    let transfer = await createTransfer(base, token, recipient.id, quote.id, input.paymentId);
    let activeQuoteId = quote.id;

    if (!transfer.ok && transfer.quoteExpired) {
      const requote = await createQuote(base, token, profileId, input.amount, input.currency);
      if (!requote.ok) return { ok: false, error: requote.error, providerEnvironment };
      activeQuoteId = requote.id;
      transfer = await createTransfer(base, token, recipient.id, requote.id, input.paymentId);
    }

    if (!transfer.ok) return { ok: false, error: transfer.error, providerEnvironment };

    // Codex F3(a): persist the transferId NOW — before funding. If the caller's
    // persist throws, do NOT fund (an unfunded transfer harmlessly expires); return
    // the transferId on the failure so the caller can still record it and the row
    // stays recoverable rather than becoming an invisible SENT/null-id strand.
    if (opts.onTransferCreated) {
      try {
        await opts.onTransferCreated(transfer.id, providerEnvironment);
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
          providerEnvironment,
        };
      }
    }

    // Spec 3.1/§5: the FINAL emergency-stop gate re-checked immediately BEFORE funding.
    // The transfer is already created + its id persisted, so on an OFF (or throwing) gate
    // we skip funding and leave the row SENT + id for reconciliation — never guessed
    // FAILED, never funded past a flipped kill switch.
    if (opts.beforeFund) {
      let proceed: boolean;
      try {
        proceed = await opts.beforeFund();
      } catch {
        proceed = false; // a broken kill switch must fail CLOSED — do not fund
      }
      if (!proceed) {
        return {
          ok: false,
          error: "Wise sending halted by the emergency stop before funding",
          transferId: transfer.id,
          quoteId: activeQuoteId,
          recipientId: recipient.id,
          providerEnvironment,
          haltedBeforeFund: true,
        };
      }
    }

    // Step 4 — fund (parsed: COMPLETED / REJECTED / AMBIGUOUS — see fundTransfer)
    const funded = await fundTransfer(base, token, profileId, transfer.id);
    if (!funded.ok) {
      return {
        ok: false,
        error: funded.error,
        transferId: transfer.id,
        quoteId: activeQuoteId,
        recipientId: recipient.id,
        providerEnvironment,
        // Definitive → REJECTED (money did not move); otherwise → AMBIGUOUS
        // (outcome unknown; caller keeps the row SENT for reconciliation).
        fundingOutcome: funded.definitive ? "REJECTED" : "AMBIGUOUS",
        errorCode: funded.errorCode,
      };
    }

    return {
      ok: true,
      transferId: transfer.id,
      quoteId: activeQuoteId,
      recipientId: recipient.id,
      providerEnvironment,
      fundingOutcome: "COMPLETED",
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Unknown Wise payout error";
    return { ok: false, error: msg };
  }
}

/**
 * Executes the full Wise payout flow for a given Payment, using the BRAND's
 * own connected Wise integration (looked up by brandId). Never throws.
 * Returns a structured result. On "quote expired" errors during transfer
 * creation, the quote is regenerated once and the transfer is retried.
 */
export async function sendWisePayout(
  brandId: string,
  input: WisePayoutInput,
  opts: SendWisePayoutOptions = {},
): Promise<WisePayoutResult> {
  // Spec 6 (invariant 3, S3): reject a non-USD currency BEFORE any provider
  // call OR DB lookup — checked here too (not just inside the shared core)
  // so the guard stays the very first thing this entrypoint does, byte-
  // identical to its pre-refactor behavior.
  if ((input.currency as string) !== "USD") {
    return {
      ok: false,
      error: `Unsupported Wise payout currency "${input.currency}" — only USD is supported`,
    };
  }
  const loaded = await loadWiseIntegration(brandId);
  if (!loaded.ok) return { ok: false, error: loaded.error };
  return sendWisePayoutCore(loaded.value, input, opts);
}

/**
 * Escrow epic (U4) — the SAME Wise payout flow, sent from RIPPLE'S OWN Wise
 * Business profile instead of a brand's connected account. `credentials`
 * comes from `lib/payout/platform-credentials.ts` (env-configured,
 * `PLATFORM_WISE_API_TOKEN`/`PLATFORM_WISE_PROFILE_ID`). Never throws.
 */
export async function sendWisePayoutWithCredentials(
  credentials: WiseCredentials,
  input: WisePayoutInput,
  opts: SendWisePayoutOptions = {},
): Promise<WisePayoutResult> {
  return sendWisePayoutCore(credentials, input, opts);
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

async function getWiseTransferStatusCore(
  token: string,
  live: boolean,
  transferId: number,
): Promise<{ status: string } | null> {
  try {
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

/**
 * Fetches the current state of a Wise transfer, using the BRAND's own
 * connected integration. Used for reconciliation. Returns null on error so
 * the caller can fall back gracefully.
 */
export async function getWiseTransferStatus(
  brandId: string,
  transferId: number,
): Promise<{ status: string } | null> {
  // Codex G7(F13): READ-ONLY — poll even a soft-disconnected (but credentialed)
  // integration so the hourly reconciler + the 6h stuck alert survive a
  // disconnect. This is the ONLY caller allowed to read a DISCONNECTED integration.
  const loaded = await loadWiseIntegration(brandId, {
    allowDisconnectedReadOnly: true,
  });
  if (!loaded.ok) return null;
  return getWiseTransferStatusCore(loaded.value.token, loaded.value.live, transferId);
}

/**
 * Escrow epic (U4, round 2 — H9) — the SAME transfer-status read, using
 * RIPPLE'S OWN Wise Business profile instead of a brand's connected
 * account. Backs the escrow Wise AMBIGUOUS-outcome reconciliation tick
 * (lib/escrow/wise-reconcile.ts). Never throws; returns null on error.
 */
export async function getWiseTransferStatusWithCredentials(
  credentials: WiseCredentials,
  transferId: number,
): Promise<{ status: string } | null> {
  return getWiseTransferStatusCore(credentials.token, credentials.live, transferId);
}
