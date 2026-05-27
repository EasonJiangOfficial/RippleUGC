/**
 * POST /api/stripe/webhook
 * Receives Stripe events and keeps our DB in sync with subscription state.
 *
 * Events handled:
 *  - checkout.session.completed     → activate PRO (subscription) OR
 *                                     mark a Portfolio PAID (one-time payment)
 *  - invoice.paid                   → renew PRO
 *  - customer.subscription.deleted  → downgrade to FREE
 *  - customer.subscription.updated  → handle plan changes / cancellations
 */
import { NextRequest, NextResponse } from "next/server";
import { stripe } from "@/lib/stripe";
import { prisma } from "@/lib/prisma";
import type Stripe from "stripe";
import { markPaid } from "@/lib/portfolio/lifecycle";
import { enqueuePortfolioJob } from "@/lib/portfolio/queue";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

/**
 * Handle a $50 one-time portfolio payment. Idempotent — `markPaid` no-ops if
 * `paidAt` is already set. If the portfolio was taken down, enqueue a
 * REGENERATION job so the worker redeploys it to restore the site.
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

  // Bind the event to the checkout session our own /checkout route recorded
  // for this portfolio. A webhook whose session id does not match the stored
  // one is not trusted to flip payment state.
  const existing = await prisma.portfolio.findUnique({
    where: { id: portfolioId },
    select: { id: true, stripeCheckoutSessionId: true },
  });
  if (!existing) {
    console.error(`[stripe/webhook] portfolio ${portfolioId} not found`);
    return;
  }
  if (
    existing.stripeCheckoutSessionId &&
    existing.stripeCheckoutSessionId !== session.id
  ) {
    console.error(
      `[stripe/webhook] portfolio ${portfolioId} session mismatch — ignoring`,
    );
    return;
  }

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
  const user = await prisma.user.findFirst({
    where: { stripeCustomerId: customerId },
  });
  if (!user) return;

  const priceId = subscription.items.data[0]?.price.id ?? null;
  // cancel_at is the scheduled cancellation date (null if not cancelling)
  const planExpiresAt = subscription.cancel_at
    ? new Date(subscription.cancel_at * 1000)
    : null;

  await prisma.user.update({
    where: { id: user.id },
    data: {
      plan: "PRO",
      stripeSubscriptionId: subscription.id,
      stripePriceId: priceId,
      planExpiresAt,
      // Subscribing IS the trial decision — clear the pricing-decision gate
      // so a user who reaches Pro via Stripe checkout is never re-prompted.
      trialDecisionMade: true,
    },
  });
}

async function deactivatePro(customerId: string) {
  await prisma.user.updateMany({
    where: { stripeCustomerId: customerId },
    data: {
      plan: "FREE",
      stripeSubscriptionId: null,
      stripePriceId: null,
      planExpiresAt: null,
    },
  });
}

export async function POST(req: NextRequest) {
  const body = await req.text();
  const sig = req.headers.get("stripe-signature");

  if (!sig) {
    return NextResponse.json({ error: "Missing signature" }, { status: 400 });
  }

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(
      body,
      sig,
      process.env.STRIPE_WEBHOOK_SECRET!
    );
  } catch (err) {
    console.error("[stripe/webhook] Signature verification failed:", err);
    await recordAlert({
      severity: "WARN",
      source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
      code: ALERT_CODES.STRIPE_WEBHOOK_INVALID_SIGNATURE,
      message: err instanceof Error ? err.message : String(err),
      error: err,
    });
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  try {
    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object as Stripe.Checkout.Session;

        // Portfolio Maker — $50 one-time payment (mode: "payment").
        if (
          session.mode === "payment" &&
          session.metadata?.kind === "portfolio"
        ) {
          await handlePortfolioPayment(session);
          break;
        }

        if (session.mode !== "subscription" || !session.customer) break;
        const subscription = await stripe.subscriptions.retrieve(
          session.subscription as string
        );
        await activatePro(session.customer as string, subscription);
        break;
      }

      case "invoice.paid": {
        const invoice = event.data.object as Stripe.Invoice;
        if (!invoice.customer) break;
        // In Stripe API v2026+, subscription is nested under parent.subscription_details
        const subscriptionId =
          (invoice.parent as Stripe.Invoice.Parent & {
            subscription_details?: { subscription?: string | Stripe.Subscription };
          })?.subscription_details?.subscription;
        if (!subscriptionId) break;
        const subscription = await stripe.subscriptions.retrieve(
          typeof subscriptionId === "string" ? subscriptionId : subscriptionId.id
        );
        await activatePro(invoice.customer as string, subscription);
        break;
      }

      case "customer.subscription.updated": {
        const subscription = event.data.object as Stripe.Subscription;
        // `past_due` is a DUNNING state — Stripe is still retrying the card.
        // Downgrading here (architecture P1-12 / scenarios P1-9) instantly
        // drops a paying customer to FREE on the FIRST failed retry, before
        // Stripe's recovery window even runs. Keep Pro through `past_due`;
        // downgrade only once dunning is exhausted (`unpaid`/`canceled`) or
        // the subscription is deleted.
        if (["canceled", "unpaid"].includes(subscription.status)) {
          await deactivatePro(subscription.customer as string);
        } else if (subscription.status === "active" || subscription.status === "trialing") {
          // activatePro stores planExpiresAt from cancel_at when cancel_at_period_end is true
          await activatePro(subscription.customer as string, subscription);
        }
        // `past_due` (and other transient states) intentionally fall through —
        // no plan change while dunning is in progress.
        break;
      }

      case "customer.subscription.deleted": {
        const subscription = event.data.object as Stripe.Subscription;
        await deactivatePro(subscription.customer as string);
        break;
      }

      case "invoice.payment_failed": {
        const invoice = event.data.object as Stripe.Invoice;
        if (!invoice.customer) break;
        const user = await prisma.user.findFirst({
          where: { stripeCustomerId: invoice.customer as string },
          select: { email: true },
        });
        if (user?.email) {
          const { sendPaymentFailedEmail } = await import("@/lib/notifications");
          await sendPaymentFailedEmail(user.email).catch((e) =>
            console.error("[stripe/webhook] Failed to send payment failed email:", e)
          );
        }
        console.log(`[stripe/webhook] Payment failed for customer ${invoice.customer}`);
        break;
      }
    }
  } catch (err) {
    // The signature already verified, so the event is authentic and
    // acknowledged. Returning 500 here makes Stripe retry the SAME event
    // indefinitely (audit P2-6 / scenarios P2-8) — and since the handlers
    // above are idempotent, a retry rarely helps and instead compounds risk
    // for any non-idempotent branch. Log the failure and return 200 so the
    // event is not redelivered; surface the failure through monitoring.
    console.error(
      `[stripe/webhook] Handler error for ${event.type} (event ${event.id}) — acknowledged 200 to stop retries:`,
      err,
    );
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.API_STRIPE_WEBHOOK,
      code: ALERT_CODES.STRIPE_WEBHOOK_HANDLER_FAILED,
      message: err instanceof Error ? err.message : String(err),
      error: err,
      context: { eventType: event.type, eventId: event.id },
    });
    return NextResponse.json({ received: true, handlerError: true });
  }

  return NextResponse.json({ received: true });
}
