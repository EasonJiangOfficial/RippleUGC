/**
 * Creator payout currencies — the SAVE-TIME table.
 *
 * WHY THIS EXISTS (and what it is deliberately NOT)
 * ─────────────────────────────────────────────────
 * #1040 uncapped the Wise rail so a creator can be paid in their own currency,
 * and made the send-time check a LIVE PROBE — `GET /v1/quotes/{id}/account-
 * requirements`, looking for a `"type": "email"` group (see
 * `assertEmailRecipientSupported` in `lib/payout/wise-payouts.ts`). That probe is
 * and remains the ONLY AUTHORITY on whether a corridor can actually be paid to an
 * email recipient. It fails closed, and it runs BEFORE any recipient or transfer
 * is created, so a currency it rejects moves no money and leaves nothing to
 * reconcile.
 *
 * This table exists for exactly one reason the probe cannot serve: the probe
 * needs a quote, and there is no quote at the moment a creator is typing into a
 * settings form. Without a local table the creator picks "EUR", saves happily,
 * and only discovers weeks later — via a FAILED payout — that we never collect
 * the IBAN Wise demands. So the creator must be told at SAVE time.
 *
 * The safety property that makes a hand-maintained table acceptable here:
 *
 *   This table is allowed to be MORE restrictive than Wise, never LESS.
 *
 * It only ever narrows what a creator may save. It can never widen what a send
 * will accept, because the probe still runs and still fails closed. So the worst
 * case for a stale table is "a currency that would have worked isn't offered
 * yet" — a support ticket and a one-line edit below. The dangerous failure mode
 * an allowlist normally has (blessing a corridor that then builds a malformed
 * recipient) is structurally impossible: nothing here is consulted at send time.
 *
 * Read `support` accordingly — it is a claim about our EVIDENCE, not about Wise:
 *   - NEEDS_BANK_DETAILS — VERIFIED unsupported. Wise pays this currency only
 *     against bank details RippleUGC does not collect (IBAN / sort code / IFSC).
 *     Refused at save with an actionable message.
 *   - AVAILABLE — we have NO evidence it needs bank details we don't hold. That
 *     is not a promise it works; the probe decides at send time. USD is the one
 *     entry backed by production traffic, which is why it is the default.
 *
 * Currencies absent from the table entirely are refused at save: better a plain
 * "not supported yet" than storing junk that can only fail later. Adding one is
 * a single line, and costs nothing to get wrong in the permissive direction.
 *
 * CLIENT-SAFE: pure data and pure functions only — no prisma, no `decrypt`, no
 * server-only imports. The creator settings UI imports this module directly so
 * the form and the API can never disagree about which currencies are offered.
 */

/**
 * Evidence class for a payout currency. See the module header — `AVAILABLE`
 * means "not known to be blocked", NOT "confirmed to work".
 */
export type PayoutCurrencySupport = "AVAILABLE" | "NEEDS_BANK_DETAILS";

export interface PayoutCurrencyOption {
  /** Uppercase ISO-4217 alpha-3. */
  code: string;
  /** Display name for the creator-facing picker. */
  name: string;
  support: PayoutCurrencySupport;
  /**
   * NEEDS_BANK_DETAILS only: the specific detail Wise requires on this corridor
   * that RippleUGC does not collect. Quoted verbatim to the creator so the
   * refusal explains itself rather than just saying "unsupported".
   */
  requires?: string;
}

/**
 * The delivery currency assumed when a creator has chosen none. Every creator
 * who predates this feature is in exactly this state, and USD is the only
 * currency the rail has ever moved money in.
 */
export const DEFAULT_PAYOUT_CURRENCY = "USD";

/** ISO-4217 alpha-3. Mirrors `CURRENCY_CODE_RE` in `lib/payout/wise-payouts.ts`. */
const CURRENCY_CODE_RE = /^[A-Z]{3}$/;

/**
 * The offered set.
 *
 * NEEDS_BANK_DETAILS entries are the ones #1040 verified against Wise's
 * per-currency recipient types: the euro-area/Nordic/CEE IBAN corridors, the UK
 * sort-code corridor, and India's IFSC corridor. They are listed (rather than
 * silently omitted) on purpose — a creator hunting for EUR should find it and
 * learn WHY it can't be used, instead of assuming the product is broken.
 *
 * AVAILABLE entries are non-IBAN, non-sort-code, non-IFSC jurisdictions where we
 * have no evidence of a bank-details requirement. Ordered by rough corridor
 * volume, USD first.
 */
export const PAYOUT_CURRENCIES: readonly PayoutCurrencyOption[] = [
  // ── Available (probe decides at send time) ──────────────────────────────
  { code: "USD", name: "US Dollar", support: "AVAILABLE" },
  { code: "CAD", name: "Canadian Dollar", support: "AVAILABLE" },
  { code: "AUD", name: "Australian Dollar", support: "AVAILABLE" },
  { code: "NZD", name: "New Zealand Dollar", support: "AVAILABLE" },
  { code: "SGD", name: "Singapore Dollar", support: "AVAILABLE" },
  { code: "HKD", name: "Hong Kong Dollar", support: "AVAILABLE" },
  { code: "JPY", name: "Japanese Yen", support: "AVAILABLE" },
  { code: "KRW", name: "South Korean Won", support: "AVAILABLE" },
  { code: "PHP", name: "Philippine Peso", support: "AVAILABLE" },
  { code: "IDR", name: "Indonesian Rupiah", support: "AVAILABLE" },
  { code: "MYR", name: "Malaysian Ringgit", support: "AVAILABLE" },
  { code: "THB", name: "Thai Baht", support: "AVAILABLE" },
  { code: "VND", name: "Vietnamese Dong", support: "AVAILABLE" },
  { code: "MXN", name: "Mexican Peso", support: "AVAILABLE" },
  { code: "BRL", name: "Brazilian Real", support: "AVAILABLE" },
  { code: "ARS", name: "Argentine Peso", support: "AVAILABLE" },
  { code: "CLP", name: "Chilean Peso", support: "AVAILABLE" },
  { code: "COP", name: "Colombian Peso", support: "AVAILABLE" },
  { code: "PEN", name: "Peruvian Sol", support: "AVAILABLE" },
  { code: "ZAR", name: "South African Rand", support: "AVAILABLE" },
  { code: "NGN", name: "Nigerian Naira", support: "AVAILABLE" },
  { code: "KES", name: "Kenyan Shilling", support: "AVAILABLE" },
  { code: "GHS", name: "Ghanaian Cedi", support: "AVAILABLE" },
  { code: "EGP", name: "Egyptian Pound", support: "AVAILABLE" },
  { code: "LKR", name: "Sri Lankan Rupee", support: "AVAILABLE" },
  { code: "BDT", name: "Bangladeshi Taka", support: "AVAILABLE" },
  { code: "NPR", name: "Nepalese Rupee", support: "AVAILABLE" },
  { code: "PKR", name: "Pakistani Rupee", support: "AVAILABLE" },

  // ── Verified unsupported: needs bank details we never collect ───────────
  { code: "EUR", name: "Euro", support: "NEEDS_BANK_DETAILS", requires: "an IBAN" },
  { code: "GBP", name: "British Pound", support: "NEEDS_BANK_DETAILS", requires: "a UK sort code and account number" },
  { code: "CHF", name: "Swiss Franc", support: "NEEDS_BANK_DETAILS", requires: "an IBAN" },
  { code: "SEK", name: "Swedish Krona", support: "NEEDS_BANK_DETAILS", requires: "an IBAN" },
  { code: "NOK", name: "Norwegian Krone", support: "NEEDS_BANK_DETAILS", requires: "an IBAN" },
  { code: "DKK", name: "Danish Krone", support: "NEEDS_BANK_DETAILS", requires: "an IBAN" },
  { code: "PLN", name: "Polish Zloty", support: "NEEDS_BANK_DETAILS", requires: "an IBAN" },
  { code: "RON", name: "Romanian Leu", support: "NEEDS_BANK_DETAILS", requires: "an IBAN" },
  { code: "BGN", name: "Bulgarian Lev", support: "NEEDS_BANK_DETAILS", requires: "an IBAN" },
  { code: "INR", name: "Indian Rupee", support: "NEEDS_BANK_DETAILS", requires: "an IFSC code" },
];

const BY_CODE = new Map(PAYOUT_CURRENCIES.map((c) => [c.code, c]));

/** The currencies a creator may actually save, USD first. */
export const AVAILABLE_PAYOUT_CURRENCIES: readonly PayoutCurrencyOption[] =
  PAYOUT_CURRENCIES.filter((c) => c.support === "AVAILABLE");

/**
 * Currencies we list but refuse — shown in the picker so a creator looking for
 * EUR/GBP finds out WHY rather than assuming we forgot them.
 */
export const BANK_DETAIL_PAYOUT_CURRENCIES: readonly PayoutCurrencyOption[] =
  PAYOUT_CURRENCIES.filter((c) => c.support === "NEEDS_BANK_DETAILS");

/** Table lookup by (already-normalized) code. */
export function payoutCurrencyOption(
  code: string,
): PayoutCurrencyOption | undefined {
  return BY_CODE.get(code);
}

export type PayoutCurrencyRejection = "malformed" | "needs_bank_details" | "unsupported";

export type PayoutCurrencyVerdict =
  | { ok: true; code: string }
  | { ok: false; reason: PayoutCurrencyRejection; message: string };

/**
 * Normalize + classify a requested payout currency.
 *
 * Accepts any case and surrounding whitespace and normalizes to uppercase, so
 * "php" and " PHP " both store as "PHP" — the creator never has to know the
 * canonical form, and we never persist two spellings of one currency.
 *
 * Refuses in three distinguishable ways so each caller can phrase the outcome
 * for its own surface (a 400 body, an inline form warning) without re-deriving
 * the rule. Every `message` is written to be read by a CREATOR: it says what
 * went wrong and what to do instead, never "invalid input".
 *
 * An absent/blank currency is NOT this function's business — that is the
 * legitimate "no preference, use USD" state and callers must treat it as such
 * BEFORE calling here. See `isBlankPayoutCurrency`.
 */
export function classifyPayoutCurrency(raw: unknown): PayoutCurrencyVerdict {
  const normalized = typeof raw === "string" ? raw.trim().toUpperCase() : "";

  if (!CURRENCY_CODE_RE.test(normalized)) {
    return {
      ok: false,
      reason: "malformed",
      message:
        "Payout currency must be a 3-letter currency code, like USD or JPY.",
    };
  }

  const option = BY_CODE.get(normalized);
  if (!option) {
    return {
      ok: false,
      reason: "unsupported",
      message: `We can't pay out in ${normalized} yet. Choose one of the listed currencies — or leave it as US Dollar and convert inside Wise.`,
    };
  }

  if (option.support === "NEEDS_BANK_DETAILS") {
    return {
      ok: false,
      reason: "needs_bank_details",
      message:
        `Wise can't pay ${option.code} to an email address — that currency needs ${option.requires}, ` +
        `which RippleUGC doesn't collect. Choose US Dollar instead: you'll receive USD in your Wise ` +
        `account and can convert it to ${option.code} there.`,
    };
  }

  return { ok: true, code: option.code };
}

/**
 * True when the creator expressed no currency preference at all. Kept as its own
 * predicate because "absent" is the state EVERY pre-existing creator is in, and
 * it must never be confused with "invalid" — an absent currency is the default
 * USD path, byte-identical to the behaviour before this feature existed.
 */
export function isBlankPayoutCurrency(raw: unknown): boolean {
  return raw == null || (typeof raw === "string" && raw.trim().length === 0);
}
