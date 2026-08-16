/**
 * Hyper Credits — THE TOP-UP PURCHASE (the `TOPUP` entry type's first writer).
 *
 * `TOPUP` has existed as a `CreditEntryType` since the engine landed, the
 * ledger rolls it into `lifetimeGrantedCredits`, and it rolls over at a cycle
 * boundary like every other credit — but NOTHING WROTE ONE. "Buy top-up
 * credits" on CreditBalanceCard and on the edit-request insufficient-balance
 * block were dead ends. This module is the money half of that button; the
 * checkout session is opened by `app/api/credits/topup/route.ts`.
 *
 * ═══ IT LIVES IN lib/stripe, NOT lib/credits ══════════════════════════════
 * `lib/credits/` is importable by the Railway worker and a sentinel test walks
 * its whole module graph (lib/credits/__tests__/boundary.test.ts). Nothing here
 * is worker-facing — it is a webhook handler — so the Stripe + alerts coupling
 * stays on this side of the boundary and the engine stays clean.
 *
 * ═══ IDEMPOTENT ON THE CHECKOUT SESSION, NOT THE EVENT ID ════════════════
 * The obvious key is `event.id`. It is the WRONG one, and the difference is a
 * double-credit:
 *
 *   - ONE session can produce TWO events. An async payment method completes the
 *     session unpaid (`checkout.session.completed`) and settles later
 *     (`checkout.session.async_payment_succeeded`) — both dispatch here, with
 *     DIFFERENT event ids and the SAME money. Keying on the event id credits
 *     the pack twice;
 *   - a redelivered event carries the same event id, so the session key is
 *     strictly stronger: it dedupes redeliveries AND the two-event case.
 *
 * The route-level `StripeEvent` ledger already short-circuits an event that
 * previously SUCCEEDED, so this is the second layer — the one that holds when
 * the first cannot (two genuinely distinct events), and when a handler crashed
 * after the ledger row was written but before it was marked processed.
 *
 * `refId` is likewise the SESSION id and not the PaymentIntent id, even though
 * CreditLedgerEntry's docstring suggests a PI. A replay must present an
 * IDENTICAL payload or `postCreditEntry` throws IdempotencyPayloadMismatchError
 * instead of acking (lib/credits/ledger.ts), and `session.payment_intent` is
 * absent on an unsettled snapshot of the same session. The PI goes in the memo,
 * where a mismatch costs nothing.
 *
 * ═══ THE CREDIT COUNT IS OURS, AND IT IS FIXED ════════════════════════════
 * `session.metadata.credits` is stamped by our OWN route when it creates the
 * session (the same trusted-linkage rule the portfolio payment path uses for
 * `metadata.portfolioId`) — a browser can neither create the session nor edit
 * its metadata. The line item is quantity 1 of a fixed pack price with NO
 * `adjustable_quantity`, so what Stripe charged and what the metadata claims
 * cannot drift apart.
 *
 * ⚠️ HUMAN CONFIG, FAIL-CLOSED: `STRIPE_CREDIT_TOPUP_PRICE_ID` must point at a
 * ONE-TIME Stripe price that sells exactly {@link CREDIT_TOPUP_PACK_CREDITS}
 * credits. Unset ⇒ the route 503s with a CRITICAL alert and sells nothing; it
 * never silently no-ops. If the pack size changes, change the constant and the
 * Stripe price in the SAME commit — they are two halves of one number.
 */
import type Stripe from "stripe";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import { getOrCreateCreditAccount, MAX_CREDIT_AMOUNT, postCreditEntry } from "@/lib/credits";
import { resolveCreditHoldability } from "@/lib/credits/adjust";
import { createNotification } from "@/lib/notification-service";

/** `session.metadata.kind` for a credit top-up. Mirrors `"portfolio"`. */
export const CREDIT_TOPUP_KIND = "credit-topup";

/**
 * Credits in one top-up pack.
 *
 * A CONSTANT rather than an env var on purpose: it must equal what the Stripe
 * price actually sells, and a code constant is reviewed while an env var is
 * edited in a dashboard at 2am.
 *
 * ⚠️ SIZING RATIONALE IS STALE (found 2026-08-15). This was originally sized
 * to equal "one month of Pro" so a creator could reason about it without a
 * calculator. PRO's monthly allotment moved to 90 (`MONTHLY_CREDIT_ALLOTMENT.PRO`,
 * lib/credits/plans.ts) and this constant was never re-derived, so a pack is
 * now 100/90 ≈ 1.11 months of Pro, not exactly one. Not a bug — nothing here
 * asserts the two are equal — but the "reason about it without a calculator"
 * framing is no longer literally true. Left unchanged pending an owner call on
 * whether the pack should be re-sized to 90 (see the report that flagged this).
 */
export const CREDIT_TOPUP_PACK_CREDITS = 100;

/**
 * The configured one-time price id, or null when this runtime cannot sell
 * top-ups. Read per call (never module-scoped) so setting the env var takes
 * effect on the next request rather than the next deploy.
 */
export function creditTopupPriceId(): string | null {
  const raw = process.env.STRIPE_CREDIT_TOPUP_PRICE_ID?.trim();
  return raw ? raw : null;
}

/** Is this completed Checkout session one of OUR credit top-ups? */
export function isCreditTopupSession(session: Stripe.Checkout.Session): boolean {
  return session.mode === "payment" && session.metadata?.kind === CREDIT_TOPUP_KIND;
}

export interface CreditTopupResult {
  /** true only when THIS call moved the balance. false on a replay. */
  credited: boolean;
  reason:
    | "CREDITED"
    | "REPLAY"
    | "NOT_PAID"
    | "BAD_METADATA"
    /** The buyer's account cannot hold credits (LITE, FREE, trial-funded).
     *  Nothing was posted, and a CRITICAL alert was raised — see below. */
    | "CANNOT_HOLD_CREDITS";
  credits: number;
  balanceCredits: number | null;
}


function notifyBuyerTopupUncredited(
  userId: string,
  sessionId: string,
  credits: number | null,
): void {
  const amount =
    credits && credits > 0 ? `${credits} credits` : "your purchase";
  createNotification({
    userId,
    type: "CREDIT_TOPUP_UNCREDITED",
    title: "We couldn't add your credits",
    body:
      `You paid for ${amount}, but we could not add them to this account. ` +
      `We're refunding the charge. Reply if you do not see the refund in a few days.`,
    linkUrl: "/credits",
    dedupeKey: `credit-topup-uncredited:${sessionId}`,
  }).catch(() => undefined);
}

function paymentIntentId(session: Stripe.Checkout.Session): string | null {
  const pi = session.payment_intent;
  if (!pi) return null;
  return typeof pi === "string" ? pi : (pi.id ?? null);
}

/**
 * Post the `TOPUP` entry for a PAID credit-pack Checkout session.
 *
 * Never throws on a permanent condition — a malformed session is OUR bug, and
 * 3 days of Stripe retries cannot fix it, so it records a CRITICAL alert (the
 * creator paid and is uncredited: that needs a human, not a retry) and returns.
 * A transient failure — the ledger write, a DB blip — DOES throw, so the
 * webhook's retry-on-failure policy redelivers it.
 */
export async function creditTopupFromCheckoutSession(
  session: Stripe.Checkout.Session,
): Promise<CreditTopupResult> {
  // Only a SETTLED session credits anything. `checkout.session.completed` fires
  // for async payment methods before the money lands; `async_payment_succeeded`
  // is the one that follows, and it comes back through here paid.
  if (session.payment_status !== "paid") {
    console.warn(
      `[credit-topup] session ${session.id} not paid (${session.payment_status}) — no credits posted`,
    );
    return { credited: false, reason: "NOT_PAID", credits: 0, balanceCredits: null };
  }

  const userId = session.metadata?.userId ?? null;
  const credits = Number.parseInt(session.metadata?.credits ?? "", 10);
  if (
    !userId ||
    !Number.isInteger(credits) ||
    credits <= 0 ||
    credits > MAX_CREDIT_AMOUNT
  ) {
    // Unreachable unless the route that STAMPS this metadata changed shape.
    // Alert rather than throw: the money is already taken, and a retry storm
    // cannot repair metadata that is permanently wrong.
    await recordAlert({
      severity: "CRITICAL",
      source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
      code: ALERT_CODES.CREDIT_TOPUP_UNCREDITED,
      message:
        `Paid credit top-up ${session.id} has unusable metadata ` +
        `(userId=${userId ?? "(none)"}, credits=${session.metadata?.credits ?? "(none)"}) — ` +
        `the customer was charged and NOT credited. Post an ADJUSTMENT by hand.`,
      context: {
        sessionId: session.id,
        userId,
        rawCredits: session.metadata?.credits ?? null,
        paymentIntentId: paymentIntentId(session),
      },
    });
    if (userId) notifyBuyerTopupUncredited(userId, session.id, null);
    return { credited: false, reason: "BAD_METADATA", credits: 0, balanceCredits: null };
  }

  /**
   * ═══ CAN THIS ACCOUNT HOLD CREDITS AT ALL? ═══════════════════════════════
   *
   * ⚠️ THIS CHECK DID NOT EXIST, AND ITS ABSENCE WAS THE SOURCE OF STRANDED
   * MONEY. The comment that stood here argued the opposite — that crediting a
   * no-longer-metered plan was safe because "the money was taken, the credits
   * are owed, and they roll over". Two of those three are true. What is false
   * is that the credits are USABLE: `debitCredits` gates on
   * `isCreditMeteredUser`, which is false for LITE, FREE and every
   * trial-funded account, so it never spends that balance. The buyer got a
   * number, not credits — and nothing anywhere said so.
   *
   * The same predicate the debit authority and the admin adjustment tool use,
   * asked here, before anything is written. It is a HOLDABILITY question, not
   * a tier name: a LITE row moved onto a trial resolves to MAX and still
   * cannot spend.
   *
   * REFUSE LOUDLY rather than credit quietly. The customer was charged either
   * way — the only thing in our control is whether a human is told. A CRITICAL
   * alert puts it in front of one who can refund it; a posted TOPUP hides it
   * behind a balance nobody can use. This is the identical treatment unusable
   * metadata already gets above, for the identical reason.
   *
   * It does NOT throw: a plan is a permanent condition, and 3 days of Stripe
   * retries cannot change it.
   *
   * ponytail: refusal at the webhook, not prevention at checkout. The real
   * fix is that `app/api/credits/topup/route.ts` should not open a session for
   * an account that cannot hold credits — one guard, before any money moves.
   * That file is outside this change's owned paths; add it there and this
   * stays as the backstop it should always have been (a plan can change
   * between checkout and settlement, so the backstop is not redundant).
   */
  const holdability = await resolveCreditHoldability(userId);
  if (!holdability.canHold) {
    await recordAlert({
      severity: "CRITICAL",
      source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
      code: ALERT_CODES.CREDIT_TOPUP_UNCREDITED,
      message:
        `Paid credit top-up ${session.id} is for an account that cannot hold ` +
        `credits (user ${userId}, plan ${holdability.plan ?? "unknown"}) — the ` +
        `customer was charged ${credits} credits' worth and NOT credited, because ` +
        `crediting them would be unspendable. REFUND the payment.`,
      context: {
        sessionId: session.id,
        userId,
        plan: holdability.plan,
        credits,
        paymentIntentId: paymentIntentId(session),
      },
    });
    notifyBuyerTopupUncredited(userId, session.id, credits);
    return { credited: false, reason: "CANNOT_HOLD_CREDITS", credits, balanceCredits: null };
  }

  // A top-up may be the FIRST thing that materialises a CreditAccount (a user
  // whose cycle grant has not run yet). Creating one is not a grant — it starts
  // at zero.
  const account = await getOrCreateCreditAccount(userId);

  const posted = await postCreditEntry({
    creditAccountId: account.id,
    type: "TOPUP",
    amountCredits: credits,
    refType: "STRIPE_TOPUP",
    refId: session.id,
    idempotencyKey: `credit-topup:${session.id}`,
    memo: `credit pack purchase (${credits} credits), payment_intent ${paymentIntentId(session) ?? "n/a"}`,
  });

  return {
    credited: !posted.duplicate,
    reason: posted.duplicate ? "REPLAY" : "CREDITED",
    credits,
    // `.toNumber()`: `balanceCredits` is a `Prisma.Decimal` (2026-08-12).
    balanceCredits: posted.account.balanceCredits.toNumber(),
  };
}
