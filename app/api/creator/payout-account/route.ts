import { NextRequest, NextResponse } from "next/server";
import { STRIPE_CONNECT_ENABLED } from "@/lib/feature-flags";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { getStripe } from "@/lib/stripe";
import {
  connectedPayoutAccountDataFromStripe,
  type StripeAccountForPayout,
} from "@/lib/stripe/connect-account";

const payoutAccountSelect = {
  status: true,
  payoutsEnabled: true,
  transfersActive: true,
  detailsSubmitted: true,
  disabledReason: true,
  requirementsCurrentlyDue: true,
  requirementsPastDue: true,
  externalAccountLast4: true,
  payoutScheduleJson: true,
  lastSyncedEventAt: true,
} as const;

function notFound() {
  return NextResponse.json({ error: "Not found" }, { status: 404 });
}

function notStartedResponse() {
  return NextResponse.json({
    status: "NOT_STARTED",
    payoutsEnabled: false,
    transfersActive: false,
    detailsSubmitted: false,
    disabledReason: null,
    requirementsCurrentlyDue: [],
    requirementsPastDue: [],
    externalAccountLast4: null,
    payoutScheduleJson: null,
    lastSyncedEventAt: null,
  });
}

export async function GET(_req: NextRequest) {
  if (!STRIPE_CONNECT_ENABLED) return notFound();

  const { userId, error } = await requireSession();
  if (error) return error;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true },
  });
  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }
  if (user.role !== "CREATOR") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const existing = await prisma.connectedPayoutAccount.findUnique({
    where: { userId: userId! },
    select: { stripeAccountId: true },
  });
  if (!existing) return notStartedResponse();

  const stripeAccount = (await getStripe().accounts.retrieve(
    existing.stripeAccountId,
  )) as StripeAccountForPayout;

  const updated = await prisma.connectedPayoutAccount.update({
    where: { userId: userId! },
    data: connectedPayoutAccountDataFromStripe(stripeAccount),
    select: payoutAccountSelect,
  });

  return NextResponse.json(updated);
}
