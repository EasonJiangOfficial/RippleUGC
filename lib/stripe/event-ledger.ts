import type Stripe from "stripe";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export type StripeEventLedgerInsertResult =
  | { inserted: true }
  | { inserted: false; duplicate: true };

function isUniqueConstraintError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "P2002"
  );
}

export async function insertStripeEventLedger(
  event: Stripe.Event,
): Promise<StripeEventLedgerInsertResult> {
  try {
    await prisma.stripeEventLedger.create({
      data: {
        stripeEventId: event.id,
        type: event.type,
        payloadJson: event as unknown as Prisma.InputJsonValue,
      },
      select: { stripeEventId: true },
    });
    return { inserted: true };
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      return { inserted: false, duplicate: true };
    }
    throw err;
  }
}

export async function markStripeEventLedgerProcessed(
  stripeEventId: string,
): Promise<void> {
  await prisma.stripeEventLedger.update({
    where: { stripeEventId },
    data: { processedAt: new Date() },
  });
}
