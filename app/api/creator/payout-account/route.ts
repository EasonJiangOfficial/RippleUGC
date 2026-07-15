import { NextRequest, NextResponse } from "next/server";
import { getStripeConnectEnabled } from "@/lib/site-settings";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { isCreatorCapable } from "@/lib/creator/capability";
import { getStripe } from "@/lib/stripe";
import {
  connectedPayoutAccountDataFromStripe,
  type StripeAccountForPayout,
} from "@/lib/stripe/connect-account";

const payoutAccountSelect = {
  status: true,
  country: true,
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
    // null (not "US") signals NO account row yet, so the UI can offer the country
    // selector. An existing row returns its stored country (immutable after setup).
    country: null,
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
  if (!(await getStripeConnectEnabled())) return notFound();

  const { userId, error } = await requireSession();
  if (error) return error;

  // Dual-account F2: creator-capable = classic CREATOR OR a BRAND owner/community
  // leader who opted into a creator account (isCreatorEnabled). The payout account
  // is keyed on the SESSION user's OWN id below (where: { userId }), so a
  // dual-account creator only ever manages THEIR OWN creator payout identity — the
  // F1 pay-cycle guard already prevents any creatorId === brandId Payment from
  // ever existing. A dedicated VA / non-enabled BRAND stays 403.
  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true, isCreatorEnabled: true },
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
  if (!existing) return notStartedResponse();

  const stripeAccount = (await getStripe().accounts.retrieve(
    existing.stripeAccountId,
  )) as StripeAccountForPayout;

  const updated = await prisma.connectedPayoutAccount.update({
    where: { userId: userId! },
    // Sync path — never rewrite the immutable country (only creation sets it).
    data: connectedPayoutAccountDataFromStripe(stripeAccount, { omitCountry: true }),
    select: payoutAccountSelect,
  });

  return NextResponse.json(updated);
}
