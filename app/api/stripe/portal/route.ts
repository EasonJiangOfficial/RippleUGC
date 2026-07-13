/**
 * POST /api/stripe/portal
 * Opens the Stripe Customer Portal so users can manage/cancel their subscription.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import { stripe } from "@/lib/stripe";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function postHandler(_req: NextRequest) {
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

  const session = await stripe.billingPortal.sessions.create({
    customer: user.stripeCustomerId,
    return_url: `${process.env.NEXTAUTH_URL}/dashboard`,
  });

  return NextResponse.json({ url: session.url });
}

export const POST = withJsonErrorBoundary("stripe/portal POST", postHandler);
