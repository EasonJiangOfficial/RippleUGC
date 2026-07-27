/**
 * Wise Business API payout wrapper.
 *
 * Implements the 4-step Wise transfer flow:
 *   1. Create (or look up) recipient account
 *   2. Create a quote
 *   3. Create a transfer
 *   4. Fund the transfer (type=BALANCE)
 *
 * Currency model (multi-currency, 2026-07):
 *   - SOURCE is always USD. Ripple's Wise balance is USD and escrow accounting
 *     is USD-only; that is a real constraint, not a cap we chose.
 *   - TARGET (what the creator receives) is UNCAPPED. `WisePayoutInput.
 *     targetCurrency` may be any ISO-4217 code Wise supports on an email
 *     recipient; omitting it means USD and takes the exact legacy code path.
 *   - The obligation is the USD amount. We quote by `sourceAmount`, so Wise
 *     converts at its live rate and the creator receives what that buys.
 *     Ripple carries no FX risk and `Payment.amount`/the ledger stay USD.
 *   - Before any cross-currency send we ASK WISE whether the corridor accepts
 *     an email recipient (GET /v1/quotes/{id}/account-requirements) and refuse
 *     cleanly when it does not — currencies needing an IBAN / sort code /
 *     routing number are declined, never sent into a half-built recipient.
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

/**
 * The delivery currency used when a caller names none. Every pre-multi-currency
 * caller omits `targetCurrency`, so they all resolve to USD and take the exact
 * legacy USD→USD code path — same call order, same request bodies, no extra
 * round-trip. See `resolveTargetCurrency`.
 */
const DEFAULT_TARGET_CURRENCY = "USD";

/** ISO-4217 alpha-3. Anything else is refused before a single provider call. */
const CURRENCY_CODE_RE = /^[A-Z]{3}$/;

export interface WisePayoutInput {
  paymentId: string;
  recipientEmail: string;
  recipientWiseLink?: string;
  recipientName: string;
  /** The amount DEBITED from Ripple's Wise balance, always in `currency` (USD). */
  amount: number;
  /**
   * The SOURCE currency — the currency we send FROM. Stays hard-pinned to USD:
   * Ripple's Wise balance is USD and escrow accounting (`Payment.amount`, the
   * ledger) is USD-only. This is NOT the currency the creator receives.
   */
  currency: "USD";
  /**
   * The TARGET (delivery) currency — what the creator actually receives, e.g.
   * "EUR", "GBP", "PHP". Optional; omitted ⇒ USD ⇒ byte-identical legacy path.
   *
   * FX CONTRACT (owner ruling): **the USD amount is the obligation.** We always
   * debit exactly `amount` USD (the quote is built with `sourceAmount`), Wise
   * converts at its live rate, and the creator receives whatever that buys on
   * the settlement date. Ripple does NOT guarantee a local-currency figure and
   * carries no FX risk — the rate moving between close and send changes what
   * lands in the creator's account, never what Ripple owes. `Payment.amount`
   * and every ledger entry therefore keep recording the USD figure, unchanged.
   */
  targetCurrency?: string;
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
  /**
   * The DELIVERY currency this send used. Present ONLY on a cross-currency
   * send — a USD→USD result is left byte-identical to the pre-multi-currency
   * shape on purpose, so no existing caller sees a new field. Observability
   * only: the obligation is `input.amount` USD regardless of this value.
   */
  targetCurrency?: string;
  /**
   * The Wise FX rate quoted for a cross-currency send (absent when
   * source === target, where no conversion happens). Informational: recording
   * it lets support answer "why did the creator receive X?" without a Wise
   * login. It is NOT a promise — see the FX contract on `WisePayoutInput`.
   */
  exchangeRate?: number;
  /**
   * The amount Wise expects to DELIVER in `targetCurrency`, as quoted. Absent
   * for same-currency sends and whenever Wise omits it. Never written to
   * `Payment.amount` — escrow accounting stays USD.
   */
  targetAmount?: number;
}

interface WiseRecipient {
  id: number;
  accountHolderName?: string;
  currency?: string;
}

interface WiseQuoteAmount {
  currency?: string;
  value?: number | string;
}

interface WiseQuote {
  id: string;
  /** Cross-currency only: the FX rate Wise quoted for this source→target pair. */
  rate?: number;
  paymentOptions?: Array<{
    payIn?: string;
    payOut?: string;
    disabled?: boolean;
    disabledReason?: { code?: string; message?: string };
    fee?: { total?: number };
    /** v3 quote shape: what Wise will deliver on this option. */
    targetAmount?: WiseQuoteAmount | number;
  }>;
}

/**
 * One requirement "group" from `GET /v1/quotes/{quoteId}/account-requirements`.
 * `type` is the recipient-account type that group describes — "email",
 * "iban", "sort_code", "aba", "south_korean_paygate", … We only care whether
 * an "email" group is offered for the quote's currency route.
 */
interface WiseAccountRequirement {
  type?: string;
  title?: string;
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

/**
 * Normalize + validate the caller's requested DELIVERY currency.
 *
 * Omitted/empty ⇒ USD, so every existing caller keeps the legacy path exactly.
 * Anything that is not a well-formed ISO-4217 alpha-3 code is REFUSED here,
 * before any provider call — we never hand Wise a currency we cannot even
 * parse, and a typo'd code can never silently degrade into a USD send.
 */
function resolveTargetCurrency(
  requested: string | undefined,
): { ok: true; value: string } | { ok: false; error: string } {
  const raw = (requested ?? "").trim();
  if (raw.length === 0) return { ok: true, value: DEFAULT_TARGET_CURRENCY };

  const normalized = raw.toUpperCase();
  if (!CURRENCY_CODE_RE.test(normalized)) {
    return {
      ok: false,
      error: `Invalid Wise payout target currency "${raw}" — expected a 3-letter ISO currency code (e.g. "EUR")`,
    };
  }
  return { ok: true, value: normalized };
}

/**
 * R5 fail-closed gate: prove Wise offers an EMAIL recipient for this quote's
 * currency route BEFORE we construct one.
 *
 * Wise's own documented check (docs.wise.com/api-reference — "Create an email
 * recipient account"): *"confirm the availability of this recipient type by
 * checking for the `"type": "email"` class in the response from
 * GET /v1/quotes/{quoteId}/account-requirements"*. Requirements are keyed by
 * the QUOTE, which is what makes them currency-route specific.
 *
 * This is deliberately a live probe rather than a hand-maintained currency
 * allowlist: Wise's per-currency requirements change (many corridors need an
 * IBAN, a sort code, a routing number, an IFSC, …, none of which we collect),
 * and a stale local table would either block currencies that work or — far
 * worse — construct a recipient Wise rejects, or accepts wrongly, on a corridor
 * we never validated.
 *
 * FAILS CLOSED in all three unhappy cases: an HTTP error, an unparseable body,
 * or a well-formed response with no "email" group all REFUSE the send. We
 * refuse before creating any recipient or transfer, so a refusal moves no money
 * and leaves nothing to reconcile.
 */
async function assertEmailRecipientSupported(
  base: string,
  token: string,
  quoteId: string,
  targetCurrency: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const { ok, body } = await wiseFetch(
    `${base}/v1/quotes/${quoteId}/account-requirements`,
    token,
    {
      method: "GET",
      // v1.1 of the requirements payload — the shape documented above.
      headers: { "Accept-Minor-Version": "1" },
    },
  );

  if (!ok) {
    return {
      ok: false,
      error: `Could not confirm Wise supports paying ${targetCurrency} by email (${extractWiseError(
        body,
        "account requirements lookup failed",
      )}) — refusing to send`,
    };
  }

  if (!Array.isArray(body)) {
    return {
      ok: false,
      error: `Wise returned an unreadable account-requirements response for ${targetCurrency} — refusing to send`,
    };
  }

  const supportsEmail = (body as WiseAccountRequirement[]).some(
    (req) => typeof req?.type === "string" && req.type.toLowerCase() === "email",
  );

  if (!supportsEmail) {
    // The corridor is real but needs bank details we do not hold. Name what
    // Wise DOES accept so support/the brand can act on it rather than guess.
    const available = (body as WiseAccountRequirement[])
      .map((req) => req?.type)
      .filter((t): t is string => typeof t === "string" && t.length > 0);
    return {
      ok: false,
      error:
        `Wise cannot pay ${targetCurrency} to an email address — this currency requires full bank details ` +
        `(Wise accepts: ${available.join(", ") || "no listed recipient type"}), which RippleUGC does not collect. ` +
        `Ask the creator for a USD payout or a Wise account that can receive USD.`,
    };
  }

  return { ok: true };
}

async function createRecipient(
  base: string,
  token: string,
  profileId: number,
  input: WisePayoutInput,
  targetCurrency: string,
): Promise<{ ok: true; id: number } | { ok: false; error: string }> {
  const { ok, body } = await wiseFetch(`${base}/v1/accounts`, token, {
    method: "POST",
    body: JSON.stringify({
      // The recipient is scoped to the DELIVERY currency, not the source.
      // Wise: "a separate email recipient resource is needed for each currency
      // sent to a single recipient" — so this field is what actually decides
      // which currency the creator is asked to supply bank details for.
      currency: targetCurrency,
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

/**
 * Create the quote for this send.
 *
 * `sourceAmount` (never `targetAmount`) is what encodes the FX contract: we ask
 * Wise to move EXACTLY `amount` USD out of our balance and deliver whatever
 * that converts to. Quoting by `targetAmount` instead would make Ripple
 * guarantee a local-currency figure and absorb the rate move — which is
 * explicitly NOT the deal (see `WisePayoutInput.targetCurrency`).
 *
 * When `targetCurrency === sourceCurrency` the request body is byte-identical
 * to the pre-multi-currency version, including key order.
 */
async function createQuote(
  base: string,
  token: string,
  profileId: number,
  amount: number,
  currency: "USD",
  targetCurrency: string,
): Promise<
  | { ok: true; id: string; rate?: number; targetAmount?: number }
  | { ok: false; error: string }
> {
  const { ok, body } = await wiseFetch(
    `${base}/v3/profiles/${profileId}/quotes`,
    token,
    {
      method: "POST",
      body: JSON.stringify({
        sourceCurrency: currency,
        targetCurrency,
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
  let deliveredAmount: number | undefined;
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
    deliveredAmount = readQuoteAmount(balanceOption?.targetAmount);
  }
  return {
    ok: true,
    id: quote.id,
    rate: typeof quote.rate === "number" ? quote.rate : undefined,
    targetAmount: deliveredAmount,
  };
}

/**
 * Read a v3 quote money field, which Wise may express either as a bare number
 * or as `{ currency, value }` (and `value` itself may be a numeric string).
 * Purely informational — a value we cannot parse is simply omitted from the
 * result and never affects whether the send proceeds.
 */
function readQuoteAmount(
  amount: WiseQuoteAmount | number | undefined,
): number | undefined {
  if (typeof amount === "number") return Number.isFinite(amount) ? amount : undefined;
  if (!amount || typeof amount !== "object") return undefined;
  const value = amount.value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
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
        error: `Unsupported Wise payout SOURCE currency "${input.currency}" — Ripple sends from a USD balance`,
      };
    }

    // Resolve the DELIVERY currency. Refused here (before any provider call or
    // environment choice) when malformed, so a bad code can neither reach Wise
    // nor silently degrade into a USD send.
    const resolvedTarget = resolveTargetCurrency(input.targetCurrency);
    if (!resolvedTarget.ok) {
      return { ok: false, error: resolvedTarget.error };
    }
    const targetCurrency = resolvedTarget.value;
    const crossCurrency = targetCurrency !== input.currency;

    /**
     * FX observability, attached to cross-currency results ONLY so a USD result
     * keeps its exact legacy shape. Never feeds `Payment.amount` — the ledger
     * stays USD (see the FX contract on `WisePayoutInput.targetCurrency`).
     */
    const fx = (
      rate?: number,
      deliveredAmount?: number,
    ): Pick<
      WisePayoutResult,
      "targetCurrency" | "exchangeRate" | "targetAmount"
    > =>
      crossCurrency
        ? { targetCurrency, exchangeRate: rate, targetAmount: deliveredAmount }
        : {};

    const { token, profileId, live } = creds;
    const base = getWiseBase(live);
    // Spec 3.5 (S4): the ACTUAL environment this send runs against — LIVE only when the
    // brand is live AND the app is live (getWiseBase's exact rule), else SANDBOX. Stamped
    // immutably by the caller so a sandbox result can never flip a live obligation.
    const providerEnvironment: WiseProviderEnvironment =
      base === WISE_LIVE_BASE ? "LIVE" : "SANDBOX";

    // Steps 1 + 2 — recipient and quote.
    //
    // The two orders below are NOT interchangeable, and the split is deliberate:
    //
    //  • USD→USD keeps the historical order (recipient, then quote) and makes
    //    NO extra calls. It is the only rail that has ever moved money, so it
    //    stays byte-identical — same sequence, same bodies, same call count.
    //  • Cross-currency MUST quote first, because Wise keys the recipient
    //    account-requirements probe by quoteId — there is no way to ask "does
    //    this corridor accept an email recipient?" without a quote in hand.
    //    `targetAccount` is optional on a quote, so quoting first is legal.
    let recipientId: number;
    let quote: { id: string; rate?: number; targetAmount?: number };

    if (!crossCurrency) {
      const recipient = await createRecipient(
        base,
        token,
        profileId,
        input,
        targetCurrency,
      );
      if (!recipient.ok)
        return { ok: false, error: recipient.error, providerEnvironment };

      const sameCurrencyQuote = await createQuote(
        base,
        token,
        profileId,
        input.amount,
        input.currency,
        targetCurrency,
      );
      if (!sameCurrencyQuote.ok)
        return { ok: false, error: sameCurrencyQuote.error, providerEnvironment };

      recipientId = recipient.id;
      quote = sameCurrencyQuote;
    } else {
      const crossCurrencyQuote = await createQuote(
        base,
        token,
        profileId,
        input.amount,
        input.currency,
        targetCurrency,
      );
      if (!crossCurrencyQuote.ok)
        return {
          ok: false,
          error: crossCurrencyQuote.error,
          providerEnvironment,
          ...fx(),
        };

      // R5 — fail closed BEFORE constructing a recipient. A currency that needs
      // an IBAN / sort code / routing number (details we never collect) stops
      // here: nothing is created, nothing is funded, nothing to reconcile.
      const emailSupported = await assertEmailRecipientSupported(
        base,
        token,
        crossCurrencyQuote.id,
        targetCurrency,
      );
      if (!emailSupported.ok)
        return {
          ok: false,
          error: emailSupported.error,
          providerEnvironment,
          ...fx(),
        };

      const recipient = await createRecipient(
        base,
        token,
        profileId,
        input,
        targetCurrency,
      );
      if (!recipient.ok)
        return {
          ok: false,
          error: recipient.error,
          providerEnvironment,
          ...fx(),
        };

      recipientId = recipient.id;
      quote = crossCurrencyQuote;
    }

    // Step 3 — transfer (with one retry on quote expiration)
    let transfer = await createTransfer(base, token, recipientId, quote.id, input.paymentId);
    let activeQuoteId = quote.id;
    let activeRate = quote.rate;
    let activeTargetAmount = quote.targetAmount;

    if (!transfer.ok && transfer.quoteExpired) {
      // Re-quote on the SAME currency route. No second requirements probe: the
      // corridor did not change, only the expired price did.
      const requote = await createQuote(
        base,
        token,
        profileId,
        input.amount,
        input.currency,
        targetCurrency,
      );
      if (!requote.ok)
        return { ok: false, error: requote.error, providerEnvironment, ...fx() };
      activeQuoteId = requote.id;
      activeRate = requote.rate;
      activeTargetAmount = requote.targetAmount;
      transfer = await createTransfer(base, token, recipientId, requote.id, input.paymentId);
    }

    if (!transfer.ok)
      return {
        ok: false,
        error: transfer.error,
        providerEnvironment,
        ...fx(activeRate, activeTargetAmount),
      };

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
          recipientId,
          providerEnvironment,
          ...fx(activeRate, activeTargetAmount),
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
          recipientId,
          providerEnvironment,
          haltedBeforeFund: true,
          ...fx(activeRate, activeTargetAmount),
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
        recipientId,
        providerEnvironment,
        ...fx(activeRate, activeTargetAmount),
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
      recipientId,
      providerEnvironment,
      fundingOutcome: "COMPLETED",
      ...fx(activeRate, activeTargetAmount),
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
  // Spec 6 (invariant 3, S3): reject a non-USD SOURCE currency BEFORE any
  // provider call OR DB lookup — checked here too (not just inside the shared
  // core) so the guard stays the very first thing this entrypoint does. This
  // gates what we DEBIT, not what the creator receives: the delivery currency
  // (`input.targetCurrency`) is uncapped and validated inside the core.
  if ((input.currency as string) !== "USD") {
    return {
      ok: false,
      error: `Unsupported Wise payout SOURCE currency "${input.currency}" — Ripple sends from a USD balance`,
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
  // integration so the hourly reconciler + its 6h stuck alert
  // (lib/payout/wise-reconcile.ts) survive a disconnect. This is the ONLY caller
  // allowed to read a DISCONNECTED integration.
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
