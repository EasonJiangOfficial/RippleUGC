/**
 * POST /api/stripe/webhook
 * Receives Stripe events and keeps our DB in sync with subscription state.
 *
 * Events handled:
 *  - checkout.session.completed     → activate paid plan (subscription) OR
 *                                     reconcile a LEGACY Portfolio one-time
 *                                     payment (the portfolio is free now — no
 *                                     new such session can be created)
 *  - invoice.paid                   → renew PRO
 *  - customer.subscription.deleted  → downgrade to FREE
 *  - customer.subscription.updated  → handle plan changes / cancellations
 *
 * Idempotency + retry policy (post-mortem #11):
 *   - Every signature-verified event is logged in `StripeEvent` keyed by
 *     `stripeEventId`. A duplicate delivery short-circuits with 200 and
 *     does NOT re-run side effects (Stripe retries failed deliveries for
 *     up to 3 days — without dedup, a flaky handler could double-apply
 *     `invoice.paid`).
 *   - On handler exception the per-event policy decides whether to ack
 *     (200) or signal Stripe to retry (500). See `lib/stripe/event-policy.ts`.
 *   - Signature failures stay at 400 + INVALID_SIGNATURE alert (not the
 *     same code path — the event was never authenticated).
 */
import { NextRequest, NextResponse } from "next/server";
import { planForPriceId, isWarmupPriceId, stripe } from "@/lib/stripe";
import { subscriptionBilledAmount } from "@/lib/stripe-billed-amount";
import { prisma } from "@/lib/prisma";
import {
  activateWarmupEntitlement,
  deactivateWarmupEntitlement,
  shouldActivateWarmupEntitlement,
} from "@/lib/warmup/entitlement";
import { restoreCampaignsOnUpgrade } from "@/lib/campaign-archive";
import type Stripe from "stripe";
import { markPaid } from "@/lib/portfolio/lifecycle";
import { enqueuePortfolioJob } from "@/lib/portfolio/queue";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import {
  getStripeEventPolicy,
  isStripeConnectEventType,
} from "@/lib/stripe/event-policy";
import {
  insertStripeEventLedger,
  markStripeEventLedgerProcessed,
} from "@/lib/stripe/event-ledger";
import { syncConnectedPayoutAccountFromStripe } from "@/lib/stripe/connect-account";
import { grantCreditsOnPlanActivation } from "@/lib/credits/activation";
import {
  creditTopupFromCheckoutSession,
  isCreditTopupSession,
} from "@/lib/stripe/credit-topup";
import { recordConversion } from "@/lib/referral/attribution";
import { isFirstPaidInvoiceForUser } from "@/lib/referral/conversion";
import { handleReferralTransferWebhook } from "@/lib/referral/withdraw";

import {
  handleConnectedAccountPayoutEvent,
  handleFundingChargeDisputeClosed,
  handleFundingChargeDisputeCreated,
  handleFundingChargeRefunded,
  handleFundingPaymentIntentFailed,
  handleFundingPaymentIntentSucceeded,
  handlePayoutTransferEvent,
  rearmIneligibleTransfersOnAccountReady,
} from "@/lib/stripe/connect-payouts-worker";
import {
  handleEscrowDepositChargeDisputeCreated,
  handleEscrowDepositChargeRefunded,
  handleEscrowDepositPaymentIntentFailed,
  handleEscrowDepositPaymentIntentProcessing,
  handleEscrowDepositPaymentIntentSucceeded,
} from "@/lib/escrow/deposits";
import { handleEscrowConnectTransferReversed } from "@/lib/escrow/connect-webhook";

/**
 * Reconcile a LEGACY one-time portfolio payment. Idempotent — `markPaid` no-ops
 * if `paidAt` is already set. If the portfolio was taken down, enqueue a
 * REGENERATION job so the worker redeploys it to restore the site.
 *
 * The portfolio has been free on every plan since 2026-08-08 and nothing in the
 * tree opens a portfolio Checkout session any more, so this handler only ever
 * sees a session created BEFORE that change (in-flight, delayed async payment,
 * or a Stripe redelivery). It is kept precisely so such a payment is recorded
 * against its row instead of being dropped on the floor.
 */
async function handlePortfolioPayment(
  session: Stripe.Checkout.Session,
): Promise<void> {
  const portfolioId = session.metadata?.portfolioId;
  if (!portfolioId) {
    console.error("[stripe/webhook] portfolio payment missing portfolioId");
    return;
  }

  // Only act on a fully-paid session. `checkout.session.completed` can fire
  // for sessions that are not yet paid (async payment methods) — flipping the
  // portfolio to PAID on those would hand out a free site.
  if (session.payment_status !== "paid") {
    console.warn(
      `[stripe/webhook] portfolio ${portfolioId} session not paid (${session.payment_status})`,
    );
    return;
  }

  // Confirm the portfolio exists. The event itself is already
  // signature-verified by Stripe and carries `metadata.portfolioId` (the only
  // trusted linkage — set by our own /checkout route), so the session is
  // authentic and bound to THIS portfolio.
  const existing = await prisma.portfolio.findUnique({
    where: { id: portfolioId },
    select: { id: true, stripeCheckoutSessionId: true, email: true },
  });
  if (!existing) {
    // A signature-verified, paid session carries OUR own metadata.portfolioId,
    // so the portfolio genuinely should exist. A miss here is most plausibly a
    // transient read-your-write race (the portfolio row not yet committed when
    // the webhook arrives), NOT a permanent condition. Throwing makes the
    // checkout.session.* event (retry-on-failure policy) redeliver instead of
    // marking the ledger succeeded and never retrying an actionable payment.
    console.error(
      `[stripe/webhook] portfolio ${portfolioId} not found — throwing so Stripe retries (likely a not-yet-committed row)`,
    );
    throw new Error(
      `portfolio ${portfolioId} not found for paid session ${session.id}`,
    );
  }

  // A session-id mismatch with the stored `stripeCheckoutSessionId` is NOT a
  // reason to drop a genuinely-paid session: the /checkout route overwrites
  // that column on every new Checkout attempt (checkout/route.ts:84-87), so a
  // user who opens a second Checkout and then pays the FIRST one would have the
  // first (paid) session rejected — silently losing a real $50 payment with no
  // reconciliation cron. We trust the signature-verified event + paid status +
  // metadata.portfolioId binding (matched on the EVENT, not only the stored
  // session id). Log the mismatch for audit, but still honor the payment.
  if (
    existing.stripeCheckoutSessionId &&
    existing.stripeCheckoutSessionId !== session.id
  ) {
    console.warn(
      `[stripe/webhook] portfolio ${portfolioId} session ${session.id} != stored ${existing.stripeCheckoutSessionId} — honoring paid session anyway (a second checkout superseded the stored id)`,
    );
  }

  // ⚠️ THE AUTO-REFUND BRANCH THAT USED TO SIT HERE IS GONE, ON PURPOSE.
  //
  // It refunded any portfolio charge whose owner was entitled to a free
  // portfolio, then granted the site free with `paidAt` left null. Since
  // 2026-08-08 EVERY owner is entitled (lib/portfolio/entitlement.ts), so that
  // branch would now refund 100% of portfolio charges — turning "we stopped
  // selling this" into "our webhook silently refunds real money", which is an
  // owner decision, not a code one. It would also leave the paid row with
  // `paidAt: null`, i.e. indistinguishable from a never-charged free grant, and
  // that is exactly the state `alertPlatformChargeReversal` reads to suppress
  // reversal alerts — so a genuine later chargeback would have gone unnoticed.
  //
  // What reaches this function now is only an IN-FLIGHT or REPLAYED session
  // from before the charge was removed (nothing in the tree opens a portfolio
  // Checkout session any more — the $50 routes were deleted/repurposed).
  // Honour it: `markPaid` records `paidAt` + `stripePaymentIntentId` so the
  // payment is reconciled rather than orphaned, and the row still ends up
  // PAID — the same permanent state a free grant produces, so a customer who
  // paid is never left worse off than one who did not. Refunds for
  // already-charged accounts are a deliberate operator action.
  const result = await markPaid({
    portfolioId,
    stripeCheckoutSessionId: session.id,
    stripePaymentIntentId:
      typeof session.payment_intent === "string"
        ? session.payment_intent
        : (session.payment_intent?.id ?? null),
  });

  if (!result.updated) return; // duplicate webhook — nothing to do

  // Restore a previously-taken-down portfolio by redeploying it.
  if (result.wasTakenDown) {
    try {
      const job = await prisma.portfolioJob.create({
        data: {
          portfolioId,
          type: "REGENERATION",
          status: "QUEUED",
          feedback: null,
        },
      });
      const bullJobId = await enqueuePortfolioJob({
        portfolioId,
        jobId: job.id,
        type: "REGENERATION",
      });
      await prisma.portfolioJob.update({
        where: { id: job.id },
        data: { bullJobId },
      });
    } catch (err) {
      console.error("[stripe/webhook] failed to enqueue restore redeploy:", err);
    }
  }
}

async function activatePro(customerId: string, subscription: Stripe.Subscription) {
  // stripeCustomerId is @unique in the schema, so >1 match should be
  // impossible — but if data ever drifts (manual edits, a botched migration),
  // activating an *arbitrary* user would be a billing-integrity bug. Resolve
  // the customer explicitly and only act when exactly one user maps to it.
  const users = await prisma.user.findMany({
    where: { stripeCustomerId: customerId },
  });
  if (users.length === 0) return;
  if (users.length > 1) {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
      code: ALERT_CODES.STRIPE_MULTIPLE_USERS_PER_CUSTOMER,
      message: `${users.length} users share stripeCustomerId ${customerId} — refusing to activate an arbitrary user`,
      context: {
        customerId,
        userIds: users.map((u) => u.id),
        op: "activatePro",
      },
    });
    return;
  }
  const user = users[0];

  const priceId = subscription.items.data[0]?.price.id ?? null;
  const plan = priceId ? planForPriceId(priceId) : null;
  if (!plan) {
    console.error("[stripe/webhook] unknown subscription price id:", priceId);
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
      code: ALERT_CODES.STRIPE_UNMAPPED_PRICE_ID,
      message: `Subscription ${subscription.id} has unmapped price id ${priceId ?? "(none)"} — cannot determine plan`,
      context: { customerId, subscriptionId: subscription.id, priceId },
    });
    return;
  }
  // cancel_at is the scheduled cancellation date (null if not cancelling)
  const planExpiresAt = subscription.cancel_at
    ? new Date(subscription.cancel_at * 1000)
    : null;

  // `preserveUltra` USED TO LIVE HERE and is deliberately GONE (spec Q17 §2,
  // which names it as dead code once the tier is deleted). It was
  // `user.plan === "ULTRA" && plan !== "ULTRA"`, and it suppressed the `plan`
  // write so a renewal event on a legacy PRO/MAX subscription could not clobber
  // an operator-granted ULTRA back down to the tier they were leaving.
  //
  // Removing it is safe because there is nothing left for it to protect:
  // production holds 0 ULTRA rows (verified read-only 2026-07-31), and
  // 20260731140000_delete_ultra_plan_tier rewrites any that appear before deploy
  // to MAX. `planForPriceId` no longer returns ULTRA either, so the second half
  // of the old condition could never be false anyway.
  // The REAL billed amount, straight off the price already on this payload —
  // no extra Stripe call. `stripePriceId` says WHICH price; this says HOW MUCH,
  // which is the only thing that can price a grandfathered subscriber correctly
  // (spec P4 leaves them on retired prices forever). See lib/pricing-revenue.ts.
  const billed = subscriptionBilledAmount(subscription);
  await prisma.user.update({
    where: { id: user.id },
    data: {
      plan,
      stripeSubscriptionId: subscription.id,
      stripePriceId: priceId,
      stripePriceAmountCents: billed.amountCents,
      stripePriceInterval: billed.interval,
      planExpiresAt,
      // Subscribing IS the trial decision — clear the pricing-decision gate
      // so a user who reaches Pro via Stripe checkout is never re-prompted.
      trialDecisionMade: true,
    },
  });

  // ═══ HYPER CREDITS — GRANT ON THE DAY THEY PAY, NOT THE NEXT MORNING ════
  // Until this call the ONLY grant caller was the 03:00 cron, so a creator who
  // subscribed at 03:05 had a ZERO balance — and credits gate scheduling — for
  // ~24h. `grantCreditsOnPlanActivation` is idempotent per (user, billing
  // period) via CreditCycleEvent's unique triple, so this webhook replaying,
  // a `customer.subscription.updated` storm, and tonight's cron all collapse
  // onto one allotment. See lib/credits/activation.ts.
  //
  // BEST-EFFORT ON PURPOSE: the plan write above already committed. Failing the
  // webhook here would make Stripe redeliver an activation that has ALREADY
  // been applied, and the nightly cron re-grants the same (user, cycle)
  // idempotently anyway — so a grant failure costs a day, while failing the
  // activation costs the subscription. Alerted, never silent.
  try {
    await grantCreditsOnPlanActivation(user.id);
  } catch (creditErr) {
    console.error(
      "[stripe/webhook] at-activation credit grant failed (non-fatal):",
      creditErr,
    );
    try {
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
        code: ALERT_CODES.CREDIT_ACTIVATION_GRANT_FAILED,
        message: `At-activation credit grant failed for user ${user.id}: ${creditErr instanceof Error ? creditErr.message : String(creditErr)}`,
        error: creditErr,
        entityType: "user",
        entityId: user.id,
        context: { customerId, subscriptionId: subscription.id, plan },
      });
    } catch {
      // A failed ALERT must not fail an activation that already committed.
    }
  }

  // Re-upgrade auto-restore: if a previous downgrade soft-archived campaigns,
  // un-archive the most-recently-dropped ones up to the headroom this (higher)
  // plan grants. No-op when there's no headroom or nothing was downgrade-
  // archived, so it's safe to run on every activation. Best-effort — a restore
  // failure must NOT fail the webhook (the plan activation already committed);
  // the next /api/user/plan load re-attempts it.
  try {
    await restoreCampaignsOnUpgrade(user.id);
  } catch (restoreErr) {
    console.error(
      "[stripe/webhook] campaign auto-restore failed (non-fatal):",
      restoreErr,
    );
  }
}

async function deactivatePro(customerId: string, subscriptionId: string) {
  // Mirror activatePro's guard. A downgrade is destructive (drops plan to
  // FREE), so a multi-match here would mass-downgrade unrelated paying users.
  // stripeCustomerId is @unique so >1 should be impossible; if it ever
  // happens, alert and SKIP — never blanket-downgrade an ambiguous set.
  const users = await prisma.user.findMany({
    where: { stripeCustomerId: customerId },
    select: { id: true },
  });
  if (users.length === 0) return;
  if (users.length > 1) {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
      code: ALERT_CODES.STRIPE_MULTIPLE_USERS_PER_CUSTOMER,
      message: `${users.length} users share stripeCustomerId ${customerId} — refusing to mass-downgrade`,
      context: {
        customerId,
        userIds: users.map((u) => u.id),
        op: "deactivatePro",
      },
    });
    return;
  }

  // Downgrade ONLY when the canceled/deleted subscription is the one the user
  // is currently billed on. A customer can hold a second, still-active
  // subscription (a fresh checkout / pricing-decision-pro flow creates a NEW
  // sub id while a stale sub can later cancel). Keying off stripeCustomerId
  // alone would wipe a paying user to FREE when an OLD sub cancels. The
  // `stripeSubscriptionId: subscriptionId` guard in the WHERE makes this a
  // single-winner write: if the event's sub id is NOT the user's current sub,
  // updateMany matches 0 rows and we skip (the live sub survives).
  //
  // We also pin `plan IN (PRO, MAX)`: a subscription.deleted for a user who is
  // ALREADY on FREE (a redelivery, or a user who downgraded via another path)
  // should be a no-op, not a redundant write that re-nulls already-null fields.
  // count=0 then means "nothing to downgrade" — logged and skipped, idempotent.
  //
  // OWNER DECISION: a real cancellation/downgrade also clears trialEndsAt — a
  // canceled subscriber drops to FREE immediately, with no trial-granted MAX
  // lingering (effectivePlan in lib/plan.ts upgrades any user with a future
  // trialEndsAt to MAX, so leaving it set would silently keep paid features).
  const { count } = await prisma.user.updateMany({
    where: {
      id: users[0].id,
      stripeSubscriptionId: subscriptionId,
      plan: { in: ["PRO", "MAX"] },
    },
    data: {
      plan: "FREE",
      stripeSubscriptionId: null,
      // Cleared WITH the price id — a retained amount would keep pricing a
      // user who no longer has a subscription. Null is "unknown", which is
      // exactly right once the subscription is gone.
      stripePriceId: null,
      stripePriceAmountCents: null,
      stripePriceInterval: null,
      planExpiresAt: null,
      trialEndsAt: null,
    },
  });

  if (count === 0) {
    // The canceled subscription is not the user's current one (a different,
    // still-active sub is live). Log and skip rather than downgrading.
    console.warn(
      `[stripe/webhook] deactivatePro skipped — sub ${subscriptionId} is not the current subscription for customer ${customerId} (a second active sub likely survives)`,
    );
  }
}

/** The first price id on a subscription (single-price subs, as we create them). */
function subscriptionPriceId(subscription: Stripe.Subscription): string | null {
  return subscription.items?.data[0]?.price.id ?? null;
}

/**
 * Current-period-end from a subscription, across API shapes. In clover 2026+
 * the field lives on the subscription item; older shapes carry it on the
 * subscription. Best-effort — null when neither is present (display/audit only).
 */
function subscriptionPeriodEnd(subscription: Stripe.Subscription): Date | null {
  const item = subscription.items.data[0] as
    | (Stripe.SubscriptionItem & { current_period_end?: number })
    | undefined;
  const raw =
    item?.current_period_end ??
    (subscription as Stripe.Subscription & { current_period_end?: number })
      .current_period_end ??
    null;
  return typeof raw === "number" ? new Date(raw * 1000) : null;
}

/**
 * If this subscription is the VA-warmup ADD-ON (its price === STRIPE_WARMUP_PRICE_ID),
 * apply the entitlement side effect and return true so the caller SKIPS the plan
 * path (activatePro/deactivatePro map plan tiers only — a warmup price is never a
 * plan and must never touch the org's plan, nor fire an "unmapped price id" alert).
 * Returns false for a normal plan subscription (caller proceeds as before).
 *
 * `intent` selects activate (created/updated-active/invoice.paid) vs deactivate
 * (updated-canceled/unpaid, deleted).
 */
async function handleWarmupSubscriptionEvent(
  customerId: string,
  subscription: Stripe.Subscription,
  intent: "activate" | "deactivate",
  opts?: { fromCheckout?: { paymentStatus: Stripe.Checkout.Session["payment_status"] } },
): Promise<boolean> {
  const priceId = subscriptionPriceId(subscription);
  if (!isWarmupPriceId(priceId)) return false;

  if (intent === "activate") {
    // MONEY-SAFETY: only ACTIVATE the entitlement for a genuinely LIVE, settled
    // subscription. The predicate (see shouldActivateWarmupEntitlement) rejects
    // an incomplete/incomplete_expired/unpaid/past_due sub and an unsettled
    // async checkout — flipping the entitlement ON for any of those would hand
    // out unpaid warmup.
    if (
      shouldActivateWarmupEntitlement(
        subscription.status,
        opts?.fromCheckout?.paymentStatus,
      )
    ) {
      await activateWarmupEntitlement(customerId, {
        stripeSubscriptionId: subscription.id,
        stripePriceId: priceId as string,
        currentPeriodEnd: subscriptionPeriodEnd(subscription),
        // FRESHNESS KEY for the out-of-order guard — the sub's `created` (Unix
        // seconds, always present on Stripe.Subscription) is interval-safe where
        // currentPeriodEnd is not (an older annual sub can outlast a newer monthly).
        subscriptionCreatedAt: new Date(subscription.created * 1000),
      });
    } else {
      console.warn(
        `[stripe/webhook] warmup activate SKIPPED for customer ${customerId} sub ${subscription.id} — status=${subscription.status}, checkoutPaymentStatus=${opts?.fromCheckout?.paymentStatus ?? "n/a"} (not a live, settled subscription)`,
      );
    }
  } else {
    await deactivateWarmupEntitlement(customerId, subscription.id);
  }
  // ALWAYS true for a warmup price so the caller SKIPS the plan path — even when
  // we intentionally did NOT activate. A warmup price must never fall through to
  // activatePro (nor fire an "unmapped price id" alert).
  return true;
}

/**
 * ═══ THE ULTRA DOUBLE-BILLING GUARD USED TO LIVE HERE — DELETED (spec Q17) ══
 *
 * Removed as one unit: `ULTRA_DOUBLE_BILL_BILLABLE_STATUSES`,
 * `isAlreadyCanceledStripeError`, `isRetryableStripeCancelError`,
 * `neutralizeUltraLegacyCheckoutSub`, and the four call sites that ran it ahead
 * of `activatePro` (checkout.session.completed, checkout.session
 * .async_payment_succeeded, customer.subscription.created/updated, and
 * invoice.payment_succeeded).
 *
 * WHAT IT DID: a creator could open a self-serve PRO/MAX Checkout BEFORE their
 * Ultra application was approved and complete it AFTER. Approval had already
 * cancelled the subs that existed at approval time, so it never saw this new
 * one; `activatePro` would then keep plan=ULTRA (via `preserveUltra`) while
 * recording the new live PRO/MAX sub, leaving the creator paying for Ultra AND
 * a self-serve tier. The guard cancelled that sub at the source.
 *
 * WHY IT IS GONE: every premise it rested on is. Spec Q17 deleted the ULTRA
 * tier, so `user.plan !== "ULTRA"` — its entry condition — is now unsatisfiable;
 * `preserveUltra` is gone from `activatePro`; and approval no longer cancels
 * anything, because a PRO/MAX subscription is exactly what pays for the managed
 * service now (see app/api/admin/ultra/applications/[id]/route.ts). A PRO/MAX
 * sub on an approved creator is no longer a double-bill — it is the bill.
 *
 * ⛔ Do not reinstate this against roster membership. Cancelling a rostered
 * creator's subscription would cancel the subscription that entitles them.
 */

/**
 * S3 — retrieve the LIVE subscription for a lane that must branch on the
 * CURRENT status rather than the (possibly stale) event snapshot. Stripe
 * retries deliveries OUT OF ORDER for up to 3 days, so a delayed
 * created/updated(active) can carry a snapshot that says "active" for a sub
 * that has since been canceled/deleted. Returns the live subscription, or null
 * when it no longer exists (resource_missing → treat as canceled/no-op). Any
 * OTHER retrieve error propagates so the retry-on-failure policy redelivers.
 */
async function retrieveLiveSubscriptionOrNull(
  subscriptionId: string,
): Promise<Stripe.Subscription | null> {
  try {
    return await stripe.subscriptions.retrieve(subscriptionId);
  } catch (err) {
    if (
      err !== null &&
      typeof err === "object" &&
      "code" in err &&
      (err as { code?: unknown }).code === "resource_missing"
    ) {
      return null;
    }
    throw err;
  }
}

/** The charge id behind a dispute — a bare id string or an expanded Charge. */
function disputeChargeId(dispute: Stripe.Dispute): string | null {
  const { charge } = dispute;
  if (!charge) return null;
  return typeof charge === "string" ? charge : (charge.id ?? null);
}

/** The customer id on a charge — a bare id, an expanded customer, or null. */
function chargeCustomerId(charge: Stripe.Charge): string | null {
  const { customer } = charge;
  if (!customer) return null;
  if (typeof customer === "string") return customer;
  return typeof customer === "object" && "id" in customer
    ? (customer.id as string)
    : null;
}

/** The PaymentIntent id on a charge — a bare id, an expanded PI, or null. */
function chargePaymentIntentId(charge: Stripe.Charge): string | null {
  const pi = charge.payment_intent;
  if (!pi) return null;
  if (typeof pi === "string") return pi;
  return typeof pi === "object" && "id" in pi ? (pi.id as string) : null;
}

/**
 * B2 — minimal PLATFORM (non-Connect) refund/dispute visibility. A refund or
 * chargeback on a PLAN or Portfolio charge silently leaves the buyer with paid
 * access / a live site. We deliberately do NOT auto-downgrade (a refund can be
 * partial / goodwill, and a dispute may still be won): resolve the charge to the
 * owning ENTITY and record an entity-scoped alert so an operator reviews access.
 *
 * Two platform surfaces, matched in priority order:
 *   1. Portfolio one-time charge — matched by `stripePaymentIntentId`. A refund
 *      on a portfolio whose `paidAt` is null is a LEGACY entitled-owner refund
 *      the webhook itself issued back when it auto-refunded entitled MAX owners
 *      — that is not an anomaly, so it is SUPPRESSED. The webhook no longer
 *      issues those refunds (the portfolio is free for everyone, so the branch
 *      would have refunded every charge), and `markPaid` always sets `paidAt`
 *      alongside the PI id — so this suppression can now only ever match a
 *      pre-2026-08-08 row. It is retained for exactly those rows.
 *   2. Platform subscription (PRO/MAX) charge — matched by the User's
 *      `stripeCustomerId`.
 *
 * Callers only invoke this for PLATFORM events (no `event.account`). Connect /
 * connected-account reversals are handled on the Connect side and never reach
 * this platform alert.
 */
async function alertPlatformChargeReversal(
  charge: Stripe.Charge | null,
  kind: "refunded" | "disputed",
): Promise<void> {
  if (!charge) {
    console.warn(
      `[stripe/webhook] charge ${kind} with no resolvable charge — nothing to review`,
    );
    return;
  }

  const severity = kind === "disputed" ? "ERROR" : "WARN";

  // 1. Portfolio one-time charge, matched by PaymentIntent id.
  const paymentIntentId = chargePaymentIntentId(charge);
  if (paymentIntentId) {
    const portfolio = await prisma.portfolio.findFirst({
      where: { stripePaymentIntentId: paymentIntentId },
      select: { id: true, status: true, paidAt: true },
    });
    if (portfolio) {
      // LEGACY intentional entitled-owner refund (the old auto-refund branch
      // left paidAt null) — the webhook issued that refund on purpose; do not
      // alert. Unreachable for any row created after 2026-08-08.
      if (kind === "refunded" && portfolio.paidAt === null) {
        console.log(
          `[stripe/webhook] portfolio ${portfolio.id} refund with paidAt=null — intentional entitled-owner refund, no alert`,
        );
        return;
      }
      await recordAlert({
        severity,
        source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
        code: ALERT_CODES.STRIPE_PLAN_CHARGE_REVERSED,
        message: `Portfolio charge ${kind} for portfolio ${portfolio.id} (${portfolio.status}) — review whether the site should stay live`,
        entityType: "portfolio",
        entityId: portfolio.id,
        context: {
          paymentIntentId,
          chargeId: charge.id,
          portfolioStatus: portfolio.status,
          kind,
        },
      });
      return;
    }

    // DEFENSIVE FALLBACK ONLY (normally unreachable): a refund/dispute on a brand
    // Connect FUNDING charge is now matched EARLIER in the dispatch —
    // handleFundingChargeRefunded (F3, which flips REFUNDED + halts unsent transfers)
    // and handleFundingChargeDisputeCreated both break before this platform alert. This
    // block survives only as a last-resort visibility net if a funding charge somehow
    // reaches the platform reversal path; it records an alert (no status change) so the
    // reversal is never silently dropped.
    const funding = await prisma.payCycleFunding.findFirst({
      where: { stripePaymentIntentId: paymentIntentId },
      select: { id: true, payCycleId: true },
    });
    if (funding) {
      const transferredCount = await prisma.payoutTransfer.count({
        where: {
          payCycleId: funding.payCycleId,
          transferStatus: "TRANSFERRED",
        },
      });
      await recordAlert({
        severity,
        source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
        code: ALERT_CODES.STRIPE_CONNECT_FUNDING_REFUNDED,
        message: `Connect funding charge ${kind} for pay cycle ${funding.payCycleId} (paymentIntent ${paymentIntentId}) — the brand's ACH debit was reversed. ${transferredCount} creator transfer(s) already fired. No status change is applied; reconcile by hand.`,
        entityType: "payCycle",
        entityId: funding.payCycleId,
        context: {
          paymentIntentId,
          chargeId: charge.id,
          fundingId: funding.id,
          transfersAlreadyFired: transferredCount > 0,
          transferredCount,
          kind,
        },
      });
      return;
    }
  }

  // 2. Platform subscription (plan) charge, matched by customer id.
  const customerId = chargeCustomerId(charge);
  if (!customerId) {
    console.warn(
      `[stripe/webhook] charge ${kind} (${charge.id}) matched no portfolio and has no customer — nothing to review`,
    );
    return;
  }
  const user = await prisma.user.findFirst({
    where: { stripeCustomerId: customerId },
    select: { id: true, plan: true, email: true },
  });
  if (!user) {
    // Not one of our plan/portfolio customers (e.g. a brand funding-source
    // customer, or a customer we don't track) — logged skip, no crash.
    console.warn(
      `[stripe/webhook] charge ${kind} for unknown customer ${customerId} — skipping (no user maps to it)`,
    );
    return;
  }
  await recordAlert({
    severity,
    source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
    code: ALERT_CODES.STRIPE_PLAN_CHARGE_REVERSED,
    message: `Plan charge ${kind} for user ${user.id} (plan ${user.plan}) — review whether paid access should be revoked`,
    entityType: "user",
    entityId: user.id,
    context: {
      customerId,
      chargeId: charge.id,
      plan: user.plan,
      kind,
    },
  });
}

function appStripeLivemode(): boolean {
  return process.env.STRIPE_SECRET_KEY?.startsWith("sk_live_") === true;
}

function eventCreatedAt(event: Stripe.Event): Date {
  return typeof event.created === "number"
    ? new Date(event.created * 1000)
    : new Date();
}

/**
 * Dispatch the event to its handler. Extracted so the webhook entry point
 * can wrap the dispatch in idempotency + per-event-policy logic without
 * duplicating the switch statement.
 */
async function dispatchStripeEvent(event: Stripe.Event): Promise<void> {
  switch (event.type) {
    case "account.updated": {
      const account = event.data.object as Stripe.Account;
      await syncConnectedPayoutAccountFromStripe(account, eventCreatedAt(event));
      // F5(b): if this account just became READY, re-arm any POST-DEBIT transfers
      // that were flipped INELIGIBLE while it was not READY, so the next transfer
      // tick pays those already-funded creators via Connect.
      await rearmIneligibleTransfersOnAccountReady(account);
      break;
    }

    // Escrow epic U2 (deposit lifecycle): ACH us_bank_account debits report
    // "processing" while in flight, BEFORE settlement — this is the moment
    // EscrowAccount.pendingCents is credited (spec D7; never availableCents).
    // A no-op for every non-escrow PaymentIntent (no matching EscrowDeposit row).
    case "payment_intent.processing": {
      await handleEscrowDepositPaymentIntentProcessing(
        event.data.object as Stripe.PaymentIntent,
        event.account,
      );
      break;
    }

    case "payment_intent.succeeded": {
      // Codex D2(a): pass event.account so a connected-account PI (never our platform
      // ACH funding) is ignored rather than driving a funding on colliding metadata.
      await handleFundingPaymentIntentSucceeded(
        event.data.object as Stripe.PaymentIntent,
        event.account,
      );
      // Escrow epic U2: a no-op for every non-escrow PaymentIntent (no
      // matching EscrowDeposit row) — safe to call unconditionally alongside
      // the funding handler above, exactly like it.
      await handleEscrowDepositPaymentIntentSucceeded(
        event.data.object as Stripe.PaymentIntent,
        event.account,
      );
      break;
    }

    case "payment_intent.payment_failed": {
      await handleFundingPaymentIntentFailed(
        event.data.object as Stripe.PaymentIntent,
        event.account,
      );
      // Escrow epic U2: no-op for every non-escrow PaymentIntent.
      await handleEscrowDepositPaymentIntentFailed(
        event.data.object as Stripe.PaymentIntent,
        event.account,
      );
      break;
    }

    case "charge.dispute.created": {
      const dispute = event.data.object as Stripe.Dispute;
      // Codex B3: the funding PaymentIntent is created on the PLATFORM account (the
      // fund job calls paymentIntents.create with NO stripeAccount option), so a
      // dispute on OUR funding charge arrives as a PLATFORM event with NO
      // event.account. A dispute WITH event.account is the connected creator's OWN
      // Stripe activity on their OWN account — neither our funding charge nor a
      // platform plan/portfolio charge — so it is a no-op here (mirrors the
      // charge.refunded connected-account branch).
      if (event.account) {
        console.log(
          `[stripe/webhook] charge.dispute.created on connected account ${event.account} — creator's own dispute, not our funding charge; no-op`,
        );
        break;
      }
      // No event.account → platform event. Try the FUNDING dispute handler FIRST:
      // it matches the dispute's charge → payment_intent against our PayCycleFunding
      // rows and marks the funding DISPUTED. If a funding row matched (count > 0),
      // this was our ACH funding charge and we're done. Otherwise it's a PLAN or
      // Portfolio charge → fall through to the platform reversal alert.
      const funding = await handleFundingChargeDisputeCreated(dispute);
      if (funding.count > 0) break;

      // Escrow epic U2: a card dispute on a SUCCEEDED escrow deposit — the
      // post-settlement reversal path (spec §3.1). No-op (matched: false) for
      // every non-escrow dispute.
      const escrowDispute = await handleEscrowDepositChargeDisputeCreated(dispute);
      if (escrowDispute.matched) break;

      const chargeId = disputeChargeId(dispute);
      let charge: Stripe.Charge | null = null;
      if (chargeId) {
        charge =
          typeof dispute.charge === "object" && dispute.charge !== null
            ? (dispute.charge as Stripe.Charge)
            : await stripe.charges.retrieve(chargeId);
      }
      await alertPlatformChargeReversal(charge, "disputed");
      break;
    }

    // B2: a refund on a PLAN or Portfolio charge silently leaves the buyer with
    // paid access. Alert-first (no auto-downgrade) so an operator reviews it.
    case "charge.refunded": {
      // Same event.account split: a connected-account refund is the creator's
      // own Stripe activity, not a platform plan/portfolio charge — no alert.
      if (event.account) {
        console.log(
          `[stripe/webhook] charge.refunded on connected account ${event.account} — not a platform charge, no plan alert`,
        );
        break;
      }
      const refundedCharge = event.data.object as Stripe.Charge;
      // F3 (CRITICAL): try the FUNDING refund handler FIRST. If the charge maps to a
      // brand Connect funding, it ATOMICALLY moves the funding to REFUNDED and halts
      // its unsent creator transfers (so no creator is paid from clawed-back money).
      // A funding match (count > 0) means we're done — otherwise fall through to the
      // PLAN/Portfolio reversal alert. Mirrors the dispute-created dispatch above.
      const refundedFunding = await handleFundingChargeRefunded(refundedCharge);
      if (refundedFunding.count > 0) break;

      // Escrow epic U2: the dangerous late-ACH-return / R01 case — a refund
      // arriving AFTER a deposit already reached SUCCEEDED (spec §3.1). No-op
      // (matched: false) for every non-escrow charge, and also a documented
      // no-op for a PRE-settlement escrow deposit (payment_intent.payment_failed
      // already handles that path) while still reporting matched:true so it
      // doesn't fall through to the platform alert below.
      const escrowRefund = await handleEscrowDepositChargeRefunded(refundedCharge);
      if (escrowRefund.matched) break;

      await alertPlatformChargeReversal(refundedCharge, "refunded");
      break;
    }

    // F4: a dispute RESOLUTION. Previously unregistered → dropped at the default ack, so
    // an operator never learned a funding dispute was won/lost. Same event.account split:
    // a connected-account dispute is the creator's own activity, not our funding charge.
    case "charge.dispute.closed": {
      const dispute = event.data.object as Stripe.Dispute;
      if (event.account) {
        console.log(
          `[stripe/webhook] charge.dispute.closed on connected account ${event.account} — creator's own dispute, not our funding charge; no-op`,
        );
        break;
      }
      await handleFundingChargeDisputeClosed(dispute);
      break;
    }

    case "transfer.created":
    case "transfer.reversed":
    case "transfer.updated": {
      const transfer = event.data.object as Stripe.Transfer;
      await handlePayoutTransferEvent(transfer, event.type);
      await handleReferralTransferWebhook(transfer, event.type, event.account);
      // ESCROW Connect payouts are a THIRD, disjoint lane: lib/escrow/disburse.ts
      // creates its transfers directly (no PayoutTransfer row), so the handler
      // above matches zero rows for them and posted no escrow reversal — the
      // brand's escrow stayed debited for money already back in Ripple's balance.
      // Keyed strictly on the `escrowPaymentId` metadata only the escrow leg
      // stamps, so this can never double-handle a legacy transfer.
      if (event.type === "transfer.reversed" || transfer.reversed === true) {
        await handleEscrowConnectTransferReversed(transfer, event.type);
      }
      break;
    }

    case "payout.paid": {
      await handleConnectedAccountPayoutEvent(
        event.data.object as Stripe.Payout,
        event.account,
        "PAID",
      );
      break;
    }

    case "payout.failed": {
      await handleConnectedAccountPayoutEvent(
        event.data.object as Stripe.Payout,
        event.account,
        "FAILED",
      );
      break;
    }

    case "checkout.session.completed": {
      const session = event.data.object as Stripe.Checkout.Session;

      // Portfolio Maker — LEGACY one-time payment (mode: "payment"). No new
      // session of this kind can be created; see handlePortfolioPayment.
      if (
        session.mode === "payment" &&
        session.metadata?.kind === "portfolio"
      ) {
        await handlePortfolioPayment(session);
        break;
      }

      // Hyper Credits top-up — one-time payment (mode: "payment"). Idempotent
      // on the SESSION id, not this event id, so the unpaid-then-settled pair
      // (completed + async_payment_succeeded) credits exactly once.
      if (isCreditTopupSession(session)) {
        await creditTopupFromCheckoutSession(session);
        break;
      }

      if (session.mode !== "subscription" || !session.customer) break;
      const subscription = await stripe.subscriptions.retrieve(
        session.subscription as string,
      );
      // VA-warmup add-on checkout → entitlement, NOT a plan change. Pass the
      // session payment_status so a not-yet-settled async checkout can't
      // activate the entitlement before the money lands.
      if (
        await handleWarmupSubscriptionEvent(
          session.customer as string,
          subscription,
          "activate",
          { fromCheckout: { paymentStatus: session.payment_status } },
        )
      ) {
        break;
      }
      await activatePro(session.customer as string, subscription);
      break;
    }

    // Async payment methods (e.g. some bank-redirect flows) complete the
    // checkout session BEFORE the funds settle, so `checkout.session.completed`
    // arrives with payment_status !== "paid" and is correctly skipped. Stripe
    // then fires `checkout.session.async_payment_succeeded` once the money
    // lands — without this case a portfolio paid asynchronously would never
    // flip to PAID (free site). Reuse the exact same paid-session handlers.
    case "checkout.session.async_payment_succeeded": {
      const session = event.data.object as Stripe.Checkout.Session;

      if (
        session.mode === "payment" &&
        session.metadata?.kind === "portfolio"
      ) {
        await handlePortfolioPayment(session);
        break;
      }

      // The settling half of an async credit-pack payment. Its sibling above
      // already ran for this SAME session (payment_status !== "paid", so it
      // credited nothing); the shared session-scoped idempotency key is what
      // makes running both safe.
      if (isCreditTopupSession(session)) {
        await creditTopupFromCheckoutSession(session);
        break;
      }

      if (session.mode !== "subscription" || !session.customer) break;
      const subscription = await stripe.subscriptions.retrieve(
        session.subscription as string,
      );
      if (
        await handleWarmupSubscriptionEvent(
          session.customer as string,
          subscription,
          "activate",
          { fromCheckout: { paymentStatus: session.payment_status } },
        )
      ) {
        break;
      }
      await activatePro(session.customer as string, subscription);
      break;
    }

    // `customer.subscription.created` is declared retry-on-failure in
    // STRIPE_EVENT_POLICY but previously had NO switch case — it fell through
    // to a no-op, the ledger was marked succeeded, and activation relied
    // entirely on checkout.session.completed / invoice.paid landing. Activate
    // here too (active/trialing only) so a paid subscription is honored even if
    // those redundant events are dropped. activatePro is idempotent.
    case "customer.subscription.created": {
      const eventSub = event.data.object as Stripe.Subscription;
      // S3: the created event can be a delayed, out-of-order retry (Stripe
      // redelivers for up to 3 days). Retrieve the LIVE subscription and branch
      // on its CURRENT status so a stale created(active) can never (re)activate
      // a sub Stripe has since canceled/deleted. resource_missing → no-op.
      const subscription = await retrieveLiveSubscriptionOrNull(eventSub.id);
      if (!subscription) break;
      if (
        subscription.status === "active" ||
        subscription.status === "trialing"
      ) {
        if (
          await handleWarmupSubscriptionEvent(
            subscription.customer as string,
            subscription,
            "activate",
          )
        ) {
          break;
        }
        await activatePro(subscription.customer as string, subscription);
      }
      break;
    }

    case "invoice.paid": {
      const invoice = event.data.object as Stripe.Invoice;
      if (!invoice.customer) break;
      // In Stripe API v2026+, subscription is nested under parent.subscription_details
      const subscriptionId = (
        invoice.parent as Stripe.Invoice.Parent & {
          subscription_details?: { subscription?: string | Stripe.Subscription };
        }
      )?.subscription_details?.subscription;
      if (!subscriptionId) {
        // Customer paid but the invoice carries no subscription reference, so
        // we can't activate their plan — they'd be stuck on FREE despite
        // paying. Alert instead of silently dropping the event.
        await recordAlert({
          severity: "ERROR",
          source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
          code: ALERT_CODES.STRIPE_INVOICE_PAID_NO_SUBSCRIPTION,
          message: `invoice.paid for customer ${invoice.customer} has no subscription reference — cannot activate plan`,
          context: { customerId: invoice.customer, invoiceId: invoice.id },
        });
        break;
      }
      const subscription = await stripe.subscriptions.retrieve(
        typeof subscriptionId === "string" ? subscriptionId : subscriptionId.id,
      );
      // Only an active/trialing subscription should (re-)grant PRO/MAX. A
      // stray invoice.paid tied to a canceled/unpaid/incomplete subscription
      // (e.g. a late-settling final invoice after a cancellation) must NOT
      // re-activate a user we already correctly downgraded — that would
      // resurrect a paid plan for a customer who is no longer subscribed.
      if (
        subscription.status !== "active" &&
        subscription.status !== "trialing"
      ) {
        console.warn(
          `[stripe/webhook] invoice.paid for customer ${invoice.customer} on subscription ${subscription.id} status=${subscription.status} — not active/trialing, skipping re-activation`,
        );
        break;
      }
      // Warmup add-on renewal → refresh the entitlement, not the plan.
      if (
        await handleWarmupSubscriptionEvent(
          invoice.customer as string,
          subscription,
          "activate",
        )
      ) {
        break;
      }
      await activatePro(invoice.customer as string, subscription);

      if ((invoice.amount_paid ?? 0) > 0) {
        try {
          const referredUsers = await prisma.user.findMany({
            where: { stripeCustomerId: invoice.customer as string },
            select: { id: true },
          });
          if (referredUsers.length === 1) {
            const referredUserId = referredUsers[0].id;
            if (await isFirstPaidInvoiceForUser(referredUserId)) {
              const planPriceId =
                subscription.items.data[0]?.price?.id ?? null;
              await recordConversion(
                referredUserId,
                event.id,
                subscription.id,
                invoice.customer as string,
                invoice,
                planPriceId,
              );
            }
          }
        } catch (referralErr) {
          console.error(
            "[stripe/webhook] referral conversion failed:",
            referralErr,
          );
        }
      }
      break;
    }

    case "customer.subscription.updated": {
      const subscription = event.data.object as Stripe.Subscription;
      // VA-warmup add-on: route to the entitlement, never the plan. Canceled/
      // unpaid → deactivate; active/trialing → (re)activate; past_due falls
      // through untouched (mirrors the plan-sub dunning policy below).
      if (isWarmupPriceId(subscriptionPriceId(subscription))) {
        if (["canceled", "unpaid"].includes(subscription.status)) {
          await handleWarmupSubscriptionEvent(
            subscription.customer as string,
            subscription,
            "deactivate",
          );
        } else if (
          subscription.status === "active" ||
          subscription.status === "trialing"
        ) {
          await handleWarmupSubscriptionEvent(
            subscription.customer as string,
            subscription,
            "activate",
          );
        }
        break;
      }
      // `past_due` is a DUNNING state — Stripe is still retrying the card.
      // Downgrading here (architecture P1-12 / scenarios P1-9) instantly
      // drops a paying customer to FREE on the FIRST failed retry, before
      // Stripe's recovery window even runs. Keep Pro through `past_due`;
      // downgrade only once dunning is exhausted (`unpaid`/`canceled`) or
      // the subscription is deleted.
      if (["canceled", "unpaid"].includes(subscription.status)) {
        await deactivatePro(subscription.customer as string, subscription.id);
      } else if (
        subscription.status === "active" ||
        subscription.status === "trialing"
      ) {
        // S3: this updated event can be a delayed, out-of-order retry — e.g. an
        // OLDER updated(active) redelivered AFTER a subscription.deleted already
        // downgraded the user to FREE. Acting on the stale "active" snapshot
        // would resurrect PRO/MAX with a dead sub id. Re-retrieve the LIVE
        // subscription and branch on its CURRENT status; only a still
        // active/trialing sub (re)activates. resource_missing / since-canceled →
        // no-op (the deactivation lanes already ran and stay unchanged).
        const live = await retrieveLiveSubscriptionOrNull(subscription.id);
        if (!live) break;
        if (live.status === "active" || live.status === "trialing") {
          // activatePro stores planExpiresAt from cancel_at when cancel_at_period_end is true
          await activatePro(subscription.customer as string, live);
        }
      }
      // `past_due` (and other transient states) intentionally fall through —
      // no plan change while dunning is in progress.
      break;
    }

    case "customer.subscription.deleted": {
      const subscription = event.data.object as Stripe.Subscription;
      // VA-warmup add-on cancellation → revoke the entitlement, not the plan.
      if (
        await handleWarmupSubscriptionEvent(
          subscription.customer as string,
          subscription,
          "deactivate",
        )
      ) {
        break;
      }
      await deactivatePro(subscription.customer as string, subscription.id);
      break;
    }

    // `trial_will_end` (Stripe's 3-day trial-lapse warning) is a DELIBERATE
    // no-op: the only RippleUGC trial (MAX) is granted without a Stripe
    // subscription, and its expiry is driven by the daily trial-end cron
    // (worker/index.ts). Handled explicitly — rather than falling through the
    // switch — so it acks 200 with NO plan mutation, and so a future maintainer
    // sees it is intentionally unhandled (not forgotten). Do NOT add a
    // trial-ending email here. Policy: ack-on-failure (lib/stripe/event-policy.ts).
    case "customer.subscription.trial_will_end":
      break;

    case "invoice.payment_failed": {
      const invoice = event.data.object as Stripe.Invoice;
      if (!invoice.customer) break;
      const user = await prisma.user.findFirst({
        where: { stripeCustomerId: invoice.customer as string },
        select: { email: true },
      });
      if (user?.email) {
        const { sendPaymentFailedEmail } = await import("@/lib/notifications");
        // Enqueue the dunning notice to the idempotent outbox, keyed by the
        // invoice id — so a Stripe webhook redelivery collapses to a SINGLE
        // send (no spam) while the outbox worker handles provider retries.
        // We still let an ENQUEUE failure propagate: invoice.payment_failed is
        // a retry-on-failure event (lib/stripe/event-policy.ts), so a 500 makes
        // Stripe redeliver rather than silently dropping the notice forever
        // (the old behaviour swallowed the error and returned 200).
        await sendPaymentFailedEmail(user.email, invoice.id);
      }
      console.log(`[stripe/webhook] Payment failed for customer ${invoice.customer}`);
      break;
    }
  }
}

export async function POST(req: NextRequest) {
  const body = await req.text();
  const sig = req.headers.get("stripe-signature");

  if (!sig) {
    return NextResponse.json({ error: "Missing signature" }, { status: 400 });
  }

  // Validate the signing secret here (inside the handler, NOT at module top —
  // a top-level throw would break the Next build/import). Without it,
  // constructEvent throws an opaque error and every delivery 500s with no
  // signal. Fail fast with a CRITICAL alert and a clear log instead.
  // Two signing secrets can be configured: the platform endpoint
  // (STRIPE_WEBHOOK_SECRET — billing + the platform's own payment_intent /
  // transfer events) and the Connect "events on connected accounts" endpoint
  // (STRIPE_CONNECT_WEBHOOK_SECRET — account.updated, payout.*). Stripe issues
  // each endpoint its OWN secret, so we verify against every configured secret
  // and accept the first that matches. When only STRIPE_WEBHOOK_SECRET is set
  // (Connect not yet live) this is byte-identical to the single-secret path.
  const signingSecrets = [
    process.env.STRIPE_WEBHOOK_SECRET,
    process.env.STRIPE_CONNECT_WEBHOOK_SECRET,
  ].filter((s): s is string => typeof s === "string" && s.length > 0);
  if (signingSecrets.length === 0) {
    console.error(
      "[stripe/webhook] No Stripe webhook signing secret is set (STRIPE_WEBHOOK_SECRET / STRIPE_CONNECT_WEBHOOK_SECRET) — cannot verify any webhook. Set one in this runtime's env.",
    );
    await recordAlert({
      severity: "CRITICAL",
      source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
      code: ALERT_CODES.STRIPE_WEBHOOK_SECRET_MISSING,
      message:
        "No Stripe webhook signing secret is configured — webhook signature verification is impossible",
    });
    return NextResponse.json(
      { error: "Webhook not configured" },
      { status: 500 },
    );
  }

  let event: Stripe.Event | null = null;
  let lastErr: unknown;
  for (const secret of signingSecrets) {
    try {
      event = stripe.webhooks.constructEvent(body, sig, secret);
      break;
    } catch (err) {
      lastErr = err;
    }
  }
  if (!event) {
    console.error("[stripe/webhook] Signature verification failed:", lastErr);
    await recordAlert({
      severity: "WARN",
      source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
      code: ALERT_CODES.STRIPE_WEBHOOK_INVALID_SIGNATURE,
      message: lastErr instanceof Error ? lastErr.message : String(lastErr),
      error: lastErr,
    });
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  if ((event.livemode === true) !== appStripeLivemode()) {
    return NextResponse.json(
      { error: "Webhook livemode mismatch" },
      { status: 400 },
    );
  }

  // NOTE: we deliberately do NOT reject "unhandled" event types with a 400 —
  // Stripe treats any non-2xx as a failed delivery and retries it for up to 3
  // days, so a 400 on an event we simply don't handle creates a retry storm.
  // Unknown types fall through to the dispatch default below and ack with 200
  // (ack-on-failure), exactly as before Connect was added.

  // The dedicated StripeEventLedger (dedupe + out-of-order recovery) is the
  // CONNECT-event lane ONLY. Billing events keep their existing StripeEvent
  // dedupe below, byte-identical — they must never touch the new ledger (a
  // billing test never mocks it, and double-dedup on the proven billing path
  // is pure regression surface).
  const isConnectEvent = isStripeConnectEventType(event.type);
  if (isConnectEvent) {
    try {
      const connectLedger = await insertStripeEventLedger(event);
      // M4: a duplicate ledger row only short-circuits when the PRIOR attempt
      // actually SUCCEEDED (processedAt set). If the row exists but was never
      // marked processed, the previous handler failed transiently (DB blip →
      // 500 → Stripe retry) — re-dispatch instead of acking a never-applied
      // Connect event. Mirrors the billing lane's `ledger?.succeeded` gate.
      if (!connectLedger.inserted && connectLedger.succeeded) {
        return NextResponse.json({ ok: true, alreadyProcessed: true });
      }
    } catch (err) {
      console.error("[stripe/webhook] StripeEventLedger insert failed:", err);
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
        code: ALERT_CODES.STRIPE_WEBHOOK_HANDLER_FAILED,
        message: `StripeEventLedger insert failed: ${err instanceof Error ? err.message : String(err)}`,
        error: err,
        context: { eventType: event.type, eventId: event.id, phase: "connect-ledger" },
      });
      return NextResponse.json(
        { received: true, ledgerError: true, retry: true },
        { status: 500 },
      );
    }

    // Codex F4: Connect events are NOT gated on the toggle here. The kill switch
    // gates INITIATION of debits/transfers (the fund and transfer jobs — all fresh
    // reads), NOT passive lifecycle bookkeeping for money already in flight. The
    // old OFF-branch marked the event PROCESSED and 200-acked it, and Stripe never
    // retries a 200 — so a transfer.reversed / payout.failed that arrived while OFF
    // was permanently dropped, and (because charge.dispute.created is a Connect
    // event by TYPE) even PLATFORM disputes were dropped while OFF. Dispatching
    // unconditionally — after signature verification + the Connect ledger dedup
    // above — lets the passive handlers record lifecycle state; the event.account
    // split inside dispatchStripeEvent still routes Connect-vs-platform correctly.
  }

  // Idempotency log — record receipt + check for prior success.
  // upsert is the right primitive here: a brand-new event INSERTs the row;
  // a redelivered event UPDATEs the attempt counter so we can see retries
  // in the admin UI. The `succeeded` short-circuit below is what makes
  // dedup actually skip side effects.
  let ledger: { id: string; succeeded: boolean } | null = null;
  try {
    const upserted = await prisma.stripeEvent.upsert({
      where: { stripeEventId: event.id },
      create: {
        stripeEventId: event.id,
        type: event.type,
        attemptCount: 1,
      },
      update: {
        attemptCount: { increment: 1 },
      },
      select: { id: true, succeeded: true },
    });
    ledger = upserted;
  } catch (err) {
    // If the ledger write itself fails, we can't safely dedup — but we
    // also can't refuse the event (Stripe will keep retrying for 3 days).
    // Log it and proceed to run the handler. The handler is the same one
    // that ran in production for months without a ledger; running it once
    // more is no worse than the pre-fix behaviour.
    console.error("[stripe/webhook] StripeEvent ledger write failed:", err);
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
      code: ALERT_CODES.STRIPE_WEBHOOK_HANDLER_FAILED,
      message: `StripeEvent ledger write failed: ${err instanceof Error ? err.message : String(err)}`,
      error: err,
      context: { eventType: event.type, eventId: event.id, phase: "ledger" },
    });
  }

  // Idempotent fast-path: this event already succeeded in a previous
  // delivery. Ack immediately so Stripe stops retrying. Side effects must
  // NOT re-run — the event is already applied.
  if (ledger?.succeeded) {
    return NextResponse.json({ ok: true, alreadyProcessed: true });
  }

  try {
    await dispatchStripeEvent(event);
  } catch (err) {
    // The signature already verified, so the event is authentic. Whether
    // we ack (200) or signal a retry (500) is decided by the per-event
    // policy — see `lib/stripe/event-policy.ts` for the rationale.
    console.error(
      `[stripe/webhook] Handler error for ${event.type} (event ${event.id}):`,
      err,
    );

    // Mark the ledger row with the failure so an admin can triage why a
    // specific event keeps re-arriving. We don't fail the request on a
    // ledger update failure — the handler exception is the primary signal.
    if (ledger) {
      const errMsg = err instanceof Error ? err.message : String(err);
      await prisma.stripeEvent
        .update({
          where: { id: ledger.id },
          data: { lastError: errMsg.slice(0, 2_000) },
        })
        .catch((e) => {
          console.error("[stripe/webhook] failed to write ledger lastError:", e);
        });
    }

    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
      code: ALERT_CODES.STRIPE_WEBHOOK_HANDLER_FAILED,
      message: err instanceof Error ? err.message : String(err),
      error: err,
      context: {
        eventType: event.type,
        eventId: event.id,
        policy: getStripeEventPolicy(event.type),
      },
    });

    const policy = getStripeEventPolicy(event.type);
    if (policy === "retry-on-failure") {
      // 500 → Stripe schedules a retry. Combined with the idempotency
      // ledger above, a successful retry will mark the event processed
      // and the next delivery will fast-path to 200.
      return NextResponse.json(
        { received: true, handlerError: true, retry: true },
        { status: 500 },
      );
    }
    // ack-on-failure (informational events / unknown types) — return 200
    // so Stripe doesn't retry a no-op forever.
    return NextResponse.json({ received: true, handlerError: true });
  }

  // Success: mark the ledger row as processed so a redelivery short-circuits.
  if (ledger) {
    await prisma.stripeEvent
      .update({
        where: { id: ledger.id },
        data: {
          processedAt: new Date(),
          succeeded: true,
          lastError: null,
        },
      })
      .catch((e) => {
        // Non-fatal: the side effects already ran. Worst case the
        // redelivery re-runs the (idempotent) handlers.
        console.error("[stripe/webhook] failed to mark ledger processed:", e);
      });
  }

  if (isConnectEvent) {
    await markStripeEventLedgerProcessed(event.id).catch((e) => {
      console.error("[stripe/webhook] failed to mark StripeEventLedger processed:", e);
    });
  }

  return NextResponse.json({ received: true });
}
