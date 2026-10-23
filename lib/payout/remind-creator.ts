/**
 * Brand → creator "add your payout details" reminder.
 *
 * The PayNow modal used to toast "Reminder sent" after a setTimeout and
 * never write an inbox row or an email. This is the real send: one in-app
 * notification plus the email side-channel, keyed so a double-click is a
 * no-op.
 */
import { prisma } from "@/lib/prisma";
import { notifyPayoutInfoReminder } from "@/lib/notification-service";
import { toNum } from "@/lib/money";

export type RemindCreatorKind = "PAYMENT" | "MATURITY_PAYMENT";

export type RemindCreatorResult =
  | { ok: true; deduped: boolean; notificationId?: string }
  | {
      ok: false;
      status: 404 | 409;
      reason: "NOT_FOUND" | "NO_CREATOR" | "ALREADY_PAID";
      message: string;
    };

const PAID_STATUSES = new Set(["SENT", "CONFIRMED"]);

export function payoutInfoRemindDedupeKey(
  kind: RemindCreatorKind,
  paymentId: string,
): string {
  return `payout-info-remind:${kind}:${paymentId}`;
}

export async function remindCreatorToAddPayoutInfo(input: {
  brandId: string;
  paymentId: string;
  kind?: RemindCreatorKind;
}): Promise<RemindCreatorResult> {
  const kind: RemindCreatorKind = input.kind ?? "PAYMENT";

  const row =
    kind === "MATURITY_PAYMENT"
      ? await prisma.payCycleMaturityPayment.findFirst({
          where: { id: input.paymentId, brandId: input.brandId },
          select: {
            id: true,
            creatorId: true,
            status: true,
            amount: true,
            currency: true,
            brand: { select: { name: true } },
            creator: { select: { id: true } },
          },
        })
      : await prisma.payment.findFirst({
          where: { id: input.paymentId, brandId: input.brandId },
          select: {
            id: true,
            creatorId: true,
            status: true,
            amount: true,
            currency: true,
            campaignId: true,
            brand: { select: { name: true } },
            creator: { select: { id: true } },
          },
        });

  if (!row) {
    return {
      ok: false,
      status: 404,
      reason: "NOT_FOUND",
      message: "Payment not found.",
    };
  }

  if (!row.creatorId || !row.creator) {
    return {
      ok: false,
      status: 409,
      reason: "NO_CREATOR",
      message: "This payment has no creator to remind.",
    };
  }

  if (PAID_STATUSES.has(row.status)) {
    return {
      ok: false,
      status: 409,
      reason: "ALREADY_PAID",
      message: "This payment is already paid.",
    };
  }

  const campaignId =
    kind === "PAYMENT" && "campaignId" in row ? row.campaignId : null;
  const linkUrl = campaignId ? `/campaigns/${campaignId}` : "/settings";

  const notified = await notifyPayoutInfoReminder({
    userId: row.creatorId,
    brandName: row.brand?.name ?? undefined,
    amount: toNum(row.amount),
    currency: row.currency,
    linkUrl,
    dedupeKey: payoutInfoRemindDedupeKey(kind, row.id),
  });

  if (!notified.ok) {
    return {
      ok: false,
      status: 409,
      reason: "NO_CREATOR",
      message: notified.error ?? "Could not send the reminder.",
    };
  }

  return {
    ok: true,
    deduped: notified.deduped === true,
    notificationId: notified.notificationId,
  };
}
