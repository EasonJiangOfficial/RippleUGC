/**
 * POST /api/stripe/portal
 * Opens the Stripe Customer Portal so users can manage/cancel their subscription.
 *
 * Body (all optional): `{ flow?: "update" | "cancel" }`
 *
 * Checkout sells upgrades. This route owns every step down. `flow_data` is
 * retried without it when Stripe rejects the portal configuration.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import { stripe } from "@/lib/stripe";
import { isRealStripeSubscriptionId } from "@/lib/plan";
import { routeHandler } from "@/lib/api/json-boundary";

async function postHandler(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const user = await prisma.user.findUnique({ where: { id: userId! } });
  if (!user?.stripeCustomerId) {
    return NextResponse.json({ error: "No billing account found" }, { status: 404 });
  }

  const body = (await req.json().catch(() => null)) as { flow?: unknown } | null;
  const flow = body?.flow === "update" || body?.flow === "cancel" ? body.flow : null;

  const subscription = isRealStripeSubscriptionId(user.stripeSubscriptionId)
    ? user.stripeSubscriptionId!
    : null;

  const base = {
    customer: user.stripeCustomerId,
    return_url: `${process.env.NEXTAUTH_URL}/billing`,
  };

  const flowData =
    flow && subscription
      ? flow === "cancel"
        ? { type: "subscription_cancel" as const, subscription_cancel: { subscription } }
        : { type: "subscription_update" as const, subscription_update: { subscription } }
      : null;

  const session = flowData
    ? await stripe.billingPortal.sessions
        .create({ ...base, flow_data: flowData })
        .catch(() => stripe.billingPortal.sessions.create(base))
    : await stripe.billingPortal.sessions.create(base);

  return NextResponse.json({ url: session.url });
}

export const POST = routeHandler("stripe/portal POST", postHandler);
