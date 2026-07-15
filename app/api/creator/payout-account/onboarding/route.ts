import { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { getStripeConnectEnabled } from "@/lib/site-settings";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { isCreatorCapable } from "@/lib/creator/capability";
import {
  createAccountLink,
  createExpressAccount,
} from "@/lib/stripe/connect";
import { connectedPayoutAccountDataFromStripe } from "@/lib/stripe/connect-account";

function notFound() {
  return NextResponse.json({ error: "Not found" }, { status: 404 });
}

function isUniqueConstraintError(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002"
  );
}

function onboardingUrls(req: NextRequest) {
  const refreshUrl = new URL("/settings", req.nextUrl.origin);
  refreshUrl.searchParams.set("stripe_connect", "refresh");

  const returnUrl = new URL("/settings", req.nextUrl.origin);
  returnUrl.searchParams.set("stripe_connect", "return");

  return {
    refreshUrl: refreshUrl.toString(),
    returnUrl: returnUrl.toString(),
  };
}

export async function POST(req: NextRequest) {
  if (!(await getStripeConnectEnabled())) return notFound();

  const { userId, error } = await requireSession();
  if (error) return error;

  // Dual-account F2: creator-capable = classic CREATOR OR a BRAND owner/community
  // leader who opted into a creator account (isCreatorEnabled). The Express
  // account is created + linked to the SESSION user's OWN connectedPayoutAccount
  // (where: { userId }), so a dual-account creator only onboards THEIR OWN creator
  // payout identity. A dedicated VA / non-enabled BRAND stays 403.
  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { email: true, role: true, isCreatorEnabled: true },
  });
  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }
  if (!isCreatorCapable(user)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const existing = await prisma.connectedPayoutAccount.findUnique({
    where: { userId: userId! },
    select: { stripeAccountId: true },
  });

  let stripeAccountId = existing?.stripeAccountId ?? null;
  if (!stripeAccountId) {
    const account = await createExpressAccount({
      email: user.email,
      metadata: { userId: userId! },
      idempotencyKey: `connect-account:${userId!}`,
    });
    stripeAccountId = account.id;

    try {
      await prisma.connectedPayoutAccount.create({
        data: {
          userId: userId!,
          stripeAccountId,
          ...connectedPayoutAccountDataFromStripe(account),
        },
      });
    } catch (err) {
      if (!isUniqueConstraintError(err)) throw err;
      const winner = await prisma.connectedPayoutAccount.findUnique({
        where: { userId: userId! },
        select: { stripeAccountId: true },
      });
      if (!winner) throw err;
      stripeAccountId = winner.stripeAccountId;
    }
  }

  const link = await createAccountLink(stripeAccountId, onboardingUrls(req));
  return NextResponse.json({ url: link.url });
}
