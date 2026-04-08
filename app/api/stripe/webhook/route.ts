/**
 * POST /api/stripe/webhook
 * Receives Stripe events and keeps our DB in sync with subscription state.
 *
 * Events handled:
 *  - checkout.session.completed     → activate PRO
 *  - invoice.paid                   → renew PRO
 *  - customer.subscription.deleted  → downgrade to FREE
 *  - customer.subscription.updated  → handle plan changes / cancellations
 */
import { NextRequest, NextResponse } from "next/server";
import { stripe } from "@/lib/stripe";
import { prisma } from "@/lib/prisma";
import type Stripe from "stripe";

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
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  try {
    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object as Stripe.Checkout.Session;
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
        if (["canceled", "unpaid", "past_due"].includes(subscription.status)) {
          await deactivatePro(subscription.customer as string);
        } else if (subscription.status === "active" || subscription.status === "trialing") {
          // activatePro stores planExpiresAt from cancel_at when cancel_at_period_end is true
          await activatePro(subscription.customer as string, subscription);
        }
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
    console.error(`[stripe/webhook] Error handling ${event.type}:`, err);
    return NextResponse.json({ error: "Handler error" }, { status: 500 });
  }

  return NextResponse.json({ received: true });
}
