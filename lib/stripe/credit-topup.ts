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
 * ═══ THE CREDIT COUNT IS OURS — BUT IT CAN STILL DISAGREE WITH THE MONEY ══
 * `session.metadata.credits` is stamped by our OWN route when it creates the
 * session (the same trusted-linkage rule the portfolio payment path uses for
 * `metadata.portfolioId`) — a browser can neither create the session nor edit
 * its metadata. The line item is quantity 1 of a fixed pack price with NO
 * `adjustable_quantity`.
 *
 * ⛔ THIS PARAGRAPH USED TO END "so what Stripe charged and what the metadata
 * claims cannot drift apart", AND THAT WAS WRONG (corrected 2026-09-06). Both
 * halves are stamped by the same route, but from TWO different sources: the
 * credits come from the pack catalogue in code, and the PRICE comes from
 * `STRIPE_CREDIT_PACK_*_PRICE_ID` — an env var, edited in a dashboard. One
 * mis-set variable charges one pack's price and credits another pack's credits.
 * Measured on the QA lane: `amount_total: 30000` ($300, CREATOR) with
 * `metadata.credits: "750"` (STUDIO) credited 750, i.e. $750 of value for $300.
 * "Cannot drift apart" was the reasoning that justified never reading
 * `amount_total`, and it is why nothing caught it. The reconciliation now lives
 * in `creditTopupFromCheckoutSession` — see `PRICE_MISMATCH`.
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
import {
  packPriceLosesMoney,
  minimumSellablePackCents,
} from "@/lib/credits/pack-floor";
import { resolveCreditHoldability } from "@/lib/credits/adjust";
import { createNotification } from "@/lib/notification-service";
import { prisma } from "@/lib/prisma";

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
 * calculator. PRO's monthly allotment is now 56 (`MONTHLY_CREDIT_ALLOTMENT.PRO`,
 * lib/credits/plans.ts — 90 from 2026-08-08, 56 since the 2026-10-21 move to
 * editing-only credits) and this constant was never re-derived, so a pack is
 * now 100/56 ≈ 1.8 months of Pro (25 edits), not exactly one. Not a bug — nothing here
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
    | "CANNOT_HOLD_CREDITS"
    /**
     * The money collected is BELOW what those credits can be redeemed for, so
     * crediting them would be a guaranteed loss. Nothing was posted and a
     * CRITICAL alert was raised. See `PRICE_MISMATCH` below.
     */
    | "PRICE_MISMATCH";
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
      `A human is looking at this. Reply if you need help.`,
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
   * ═══ DOES THE MONEY COVER THE CREDITS? ═══════════════════════════════════
   *
   * ⚠️ NOTHING ASKED THIS UNTIL 2026-09-06. Everything above range-checks
   * `metadata.credits`; `session.amount_total`, `session.line_items` and the
   * price id were never read. The pack -> price mapping is an ENV VAR resolved
   * at request time (`STRIPE_CREDIT_PACK_*_PRICE_ID`), so ONE mis-set variable
   * charged one pack's price and credited another pack's credits, silently.
   *
   * MEASURED on the QA lane: a signed `checkout.session.completed` with
   * `amount_total: 30000` ($300, the CREATOR pack) and `metadata.credits:
   * "750"` (the STUDIO pack) posted a TOPUP of 750 credits — $750 of value for
   * $300 — and the ledger memo recorded "credit pack purchase (750 credits)".
   * The credits, never the money.
   *
   * ⛳ THE FLOOR, NOT THE LIST PRICE, AND THE DIFFERENCE MATTERS. An exact
   * price match would be brittle: a Stripe coupon, a promo, or a rounding
   * change in the ladder would refuse a legitimate purchase AFTER the money was
   * taken, which strands a paying customer — the very failure this file's
   * `CANNOT_HOLD_CREDITS` check was written to stop. So the question asked is
   * the owner's actual ruling (2026-09-06): *"there shuold never be a case
   * where credits give me negative margin how is that possible"*. A discount
   * that stays above the redemption floor still credits; only a genuinely
   * loss-making amount is refused.
   *
   * `packPriceLosesMoney` derives that floor from the same constants the
   * product uses (`EDITOR_PAY_RATE_CENTS_V3` / `priceCredits("EDIT")` plus
   * Stripe's fee), so it cannot drift from the ladder. Every one of the five
   * corrected packs clears it; $300 for 750 credits is below it by $398.
   *
   * ⚠️ A NULL `amount_total` IS NOT A FAILURE. Stripe leaves it null on some
   * session shapes, and refusing on absence would strand real buyers to catch a
   * case we have no evidence for. Absent means "not checkable here" and falls
   * through — the range check above and the holdability check below still run.
   */
  const amountTotal = session.amount_total;
  if (typeof amountTotal === "number" && packPriceLosesMoney(credits, amountTotal)) {
    await recordAlert({
      severity: "CRITICAL",
      source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
      code: ALERT_CODES.CREDIT_TOPUP_UNCREDITED,
      message:
        `Paid credit top-up ${session.id} collected ${amountTotal}c for ${credits} credits, ` +
        `below the ${minimumSellablePackCents(credits)}c redemption floor — the customer was ` +
        `charged and NOT credited. Check STRIPE_CREDIT_PACK_*_PRICE_ID, then post an ` +
        `ADJUSTMENT by hand for whichever pack they meant to buy.`,
      context: {
        sessionId: session.id,
        userId,
        credits,
        amountTotalCents: amountTotal,
        floorCents: minimumSellablePackCents(credits),
        paymentIntentId: paymentIntentId(session),
      },
    });
    notifyBuyerTopupUncredited(userId, session.id, null);
    return { credited: false, reason: "PRICE_MISMATCH", credits: 0, balanceCredits: null };
  }

  /**
   * ═══ CAN THIS ACCOUNT HOLD CREDITS AT ALL? ═══════════════════════════════
   *
   * ⚠️ THIS CHECK DID NOT EXIST, AND ITS ABSENCE WAS THE SOURCE OF STRANDED
   * MONEY. The comment that stood here argued the opposite — that crediting a
   * no-longer-metered plan was safe because "the money was taken, the credits
   * are owed, and they roll over". Two of those three are true. What is false
   * is that the credits are USABLE: `debitCredits` gates on
   * `isCreditMeteredUser`, which is false for LITE and FREE, so it never
   * spends that balance. The buyer got a number, not credits — and nothing
   * anywhere said so.
   *
   * The same predicate the debit authority and the admin adjustment tool use,
   * asked here, before anything is written. It is a HOLDABILITY question, not
   * a tier name.
   *
   * ⚠️ A FUNDED TRIAL IS NO LONGER REFUSED HERE, AND THAT IS CORRECT
   * (2026-08-31). Owner: *"but still issue credits"*. A trialing creator is
   * credit-metered now and spends for real, so `resolveCreditHoldability`
   * answers `canHold: true` and a settled top-up is CREDITED rather than
   * refused. Refusing it would be the stranding this check exists to prevent,
   * pointed at the wrong cohort.
   *
   * ⛔ THAT IS NOT A WAY TO BUY CREDITS ON THE TRIAL. The refusal for that
   * lives one layer up, at CHECKOUT: `app/api/credits/topup/route.ts` returns
   * 403 for any `trialFunded` caller (owner, same day: *"don't allow them to
   * buy credits on trial"*), so no session is ever minted. This backstop only
   * decides what to do with a session that nevertheless settled — a plan that
   * changed between checkout and settlement — and for a spendable balance the
   * honest answer is to credit it.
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

// ═══════════════════════════════════════════════════════════════════════════
// THE REVERSAL HALF — a paid credit pack that came back
// ═══════════════════════════════════════════════════════════════════════════

/**
 * `charge.refunded` / `charge.dispute.created` for a CREDIT PACK.
 *
 * ⚠️ WHAT WAS BROKEN. `STRIPE_TOPUP` appeared in exactly ONE place in the
 * codebase — the grant above. Nothing ever looked for it again. So a refunded
 * or charged-back credit pack fell straight through the webhook's dispatch to
 * `alertPlatformChargeReversal`, which resolves the charge by the User's
 * `stripeCustomerId` and files
 * "Plan charge refunded — review whether paid access should be revoked".
 *
 * That is wrong twice over. The credits stay SPENDABLE (nobody is told to look
 * at the ledger), and the alert points an operator at the buyer's SUBSCRIPTION
 * — which was never refunded — so acting on it revokes paid access the customer
 * is still entitled to. A $100 pack chargeback masquerading as a plan refund is
 * a worse outcome than no alert at all.
 *
 * ═══ WHAT THIS DOES, AND WHAT IT DELIBERATELY DOES NOT ═════════════════════
 * It IDENTIFIES and REPORTS. It does not claw anything back, and that is an
 * owner decision, not an implementation gap:
 *
 *   - the credits may already be SPENT. A reversal larger than the balance
 *     drives `balanceCredits` negative, and `debitCredits` has no defined
 *     behaviour for a negative balance — it would either hard-block every
 *     future action or silently treat it as zero, and neither is a policy
 *     anyone has chosen;
 *   - a refund can be PARTIAL or goodwill, and a dispute can still be WON.
 *     Reversing on `charge.dispute.created` would claw back credits from a
 *     customer we go on to bill successfully.
 *
 * This is the same alert-first stance `alertPlatformChargeReversal` already
 * takes for plan and portfolio charges — it just does it with the RIGHT
 * identity and the RIGHT numbers. The alert carries the granted credits, the
 * live balance, and how much of the grant the balance could actually cover, so
 * the operator posts one `ADJUSTMENT` (lib/credits/adjust.ts) and is done.
 *
 * ═══ HOW A CHARGE IS TIED BACK TO A PACK ═══════════════════════════════════
 * The grant's `refId` is the CHECKOUT SESSION id, not the PaymentIntent (see
 * the module docblock for why that is right). A `Stripe.Charge` only knows its
 * PaymentIntent — so the caller resolves PI → session ids (it owns the Stripe
 * client; this module stays free of one) and passes them in. `matched: false`
 * means "not a credit pack", and the caller falls through to the plan alert
 * exactly as before.
 */
export interface CreditTopupReversalResult {
  /** True ⇒ this WAS a credit pack. The caller must NOT also file a plan alert. */
  readonly matched: boolean;
  /** Credits originally granted by the reversed purchase. 0 when unmatched. */
  readonly grantedCredits: number;
}

export async function handleCreditTopupChargeReversal(
  charge: Stripe.Charge,
  kind: "refunded" | "disputed",
  checkoutSessionIds: readonly string[],
): Promise<CreditTopupReversalResult> {
  if (checkoutSessionIds.length === 0) {
    return { matched: false, grantedCredits: 0 };
  }

  // The grant is the authority, not the Stripe session: a session that never
  // credited (BAD_METADATA, CANNOT_HOLD_CREDITS) has no ledger row, so there is
  // nothing to claw back and nothing to confuse a plan refund with.
  const grant = await prisma.creditLedgerEntry.findFirst({
    where: {
      type: "TOPUP",
      refType: "STRIPE_TOPUP",
      refId: { in: [...checkoutSessionIds] },
    },
    select: {
      id: true,
      refId: true,
      userId: true,
      amountCredits: true,
      // The relation is `account`, and the LIVE balance has to come from it —
      // `balanceAfterCredits` on the entry is a snapshot from grant time and
      // says nothing about what is left to reclaim now.
      account: { select: { balanceCredits: true } },
    },
  });

  if (!grant) return { matched: false, grantedCredits: 0 };

  // `.toNumber()`: both columns are `Prisma.Decimal` (2026-08-12).
  const grantedCredits = grant.amountCredits.toNumber();
  const balanceCredits = grant.account.balanceCredits.toNumber();
  // How much of the grant the balance could still absorb WITHOUT going
  // negative. `grantedCredits - reclaimable` is the shortfall — the number that
  // makes this the owner's call rather than a mechanical reversal.
  const reclaimableCredits = Math.max(0, Math.min(grantedCredits, balanceCredits));

  await recordAlert({
    severity: "CRITICAL",
    source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
    code: ALERT_CODES.CREDIT_TOPUP_CHARGE_REVERSED,
    message:
      `Credit pack ${kind} — checkout session ${grant.refId}, user ` +
      `${grant.userId}. ${grantedCredits} credits were granted and are ` +
      `STILL SPENDABLE; the balance is ${balanceCredits}, so at most ` +
      `${reclaimableCredits} can be reclaimed without going negative` +
      (reclaimableCredits < grantedCredits
        ? ` (${grantedCredits - reclaimableCredits} already spent).`
        : ".") +
      ` This is NOT a plan refund — the subscription was not reversed, so do not ` +
      `revoke paid access. Decide the claw-back and post an ADJUSTMENT.`,
    entityType: "user",
    entityId: grant.userId,
    context: {
      kind,
      chargeId: charge.id,
      checkoutSessionId: grant.refId,
      ledgerEntryId: grant.id,
      userId: grant.userId,
      grantedCredits,
      balanceCredits,
      reclaimableCredits,
    },
  });

  return { matched: true, grantedCredits };
}
