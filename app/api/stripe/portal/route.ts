/**
 * POST /api/stripe/portal
 * Opens the Stripe Customer Portal so users can manage/cancel their subscription.
 *
 * Body (all optional): `{ flow?: "update" | "cancel" }`
 *
 * ═══ WHY THE PORTAL OWNS EVERY STEP DOWN ═══════════════════════════════════
 * `POST /api/stripe/checkout` sells UPGRADES in place (`create_prorations`) and
 * refuses anything that lowers the bill — a smaller tier, or a shorter
 * commitment at the same tier — with `nextHref: "/billing"`. This route is the
 * other half of that split. A step down needs three things checkout cannot
 * honestly give: the NEW price shown before it is agreed, the DATE it takes
 * effect, and an explicit confirmation. Stripe's portal does all three, keeps
 * the proration maths on Stripe's side, and is the only surface that can also
 * cancel.
 *
 * ═══ `flow` IS A DEEP LINK, NEVER A PERMISSION ═════════════════════════════
 * It only decides which portal screen opens first. Stripe re-derives what this
 * customer may actually do from the portal CONFIGURATION, so a client asking
 * for "cancel" on a customer with nothing to cancel gets Stripe's own answer,
 * not ours. Nothing here grants anything.
 *
 * ⚠️ `flow_data` IS REJECTED BY STRIPE when the portal configuration does not
 * have the matching capability switched on (`subscription_update` needs the
 * sellable products listed on it; `subscription_cancel` needs cancellation
 * enabled). That is a Stripe DASHBOARD setting, not code, so this route cannot
 * assume it. It retries WITHOUT `flow_data` rather than surfacing an error —
 * the customer still lands in their billing portal and can navigate, which is a
 * worse first screen but never a dead end. Failing closed here would recreate
 * the exact bug this whole change exists to remove: a control that leads
 * nowhere.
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

  // GUARDRAIL: Stripe billing mutations are blocked while an admin is
  // logged in as this account (admin act-as) — see lib/admin/impersonation.ts.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const user = await prisma.user.findUnique({ where: { id: userId! } });
  if (!user?.stripeCustomerId) {
    return NextResponse.json({ error: "No billing account found" }, { status: 404 });
  }

  // A body is optional — the pre-existing callers send none, and an
  // unparseable one is a plain portal open, not a 400.
  const body = (await req.json().catch(() => null)) as { flow?: unknown } | null;
  const flow = body?.flow === "update" || body?.flow === "cancel" ? body.flow : null;

  // Both deep links act ON a subscription, so both need its id. Without a real
  // one there is nothing to point them at and the plain portal is the answer.
  const subscription = isRealStripeSubscriptionId(user.stripeSubscriptionId)
    ? user.stripeSubscriptionId!
    : null;

  const base = {
    customer: user.stripeCustomerId,
    // Back to /billing, not /dashboard: the customer came from the page that
    // shows where they stand, and that is the page that must reflect whatever
    // they just changed.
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
