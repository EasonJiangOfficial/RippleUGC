import type Stripe from "stripe";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export type StripeEventLedgerInsertResult =
  | { inserted: true }
  // M4: on a duplicate we surface whether the PRIOR attempt actually finished
  // (processedAt != null). The webhook only short-circuits a redelivery when
  // the prior attempt SUCCEEDED — a row whose processedAt is still null means
  // the previous handler failed transiently and MUST be re-dispatched (mirrors
  // the billing lane's `ledger?.succeeded` gate). `succeeded` is the boolean
  // form of that check, kept for call-site readability.
  | {
      inserted: false;
      duplicate: true;
      processedAt: Date | null;
      succeeded: boolean;
    };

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
      // The row already exists. Read its processedAt so the caller can decide
      // whether the prior attempt succeeded (skip) or failed (re-dispatch).
      const prior = await prisma.stripeEventLedger.findUnique({
        where: { stripeEventId: event.id },
        select: { processedAt: true },
      });
      const processedAt = prior?.processedAt ?? null;
      return {
        inserted: false,
        duplicate: true,
        processedAt,
        succeeded: processedAt != null,
      };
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
