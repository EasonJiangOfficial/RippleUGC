/**
 * Referral withdrawal reconciliation — recover stuck PROCESSING withdrawals.
 */
import { prisma } from "@/lib/prisma";
import { stripe } from "@/lib/stripe";
import {
  handleReferralTransferWebhook,
  markUnsentWithdrawalFailed,
} from "@/lib/referral/withdraw";

const STUCK_THRESHOLD_MS = 30 * 60 * 1000;

export interface ReferralWithdrawalReconcileResult {
  failed: number;
  reconciled: number;
}

/**
 * PROCESSING withdrawals older than 30 minutes:
 * - null stripeTransferId → mark FAILED and release commissions
 * - with stripeTransferId → retrieve transfer from Stripe and reconcile status
 */
export async function recoverStuckReferralWithdrawals(): Promise<ReferralWithdrawalReconcileResult> {
  const cutoff = new Date(Date.now() - STUCK_THRESHOLD_MS);

  const stuck = await prisma.referralWithdrawal.findMany({
    where: {
      status: "PROCESSING",
      createdAt: { lt: cutoff },
    },
    select: {
      id: true,
      stripeTransferId: true,
    },
  });

  let failed = 0;
  let reconciled = 0;

  for (const row of stuck) {
    if (!row.stripeTransferId) {
      await markUnsentWithdrawalFailed(
        row.id,
        "Timed out without Stripe transfer id",
      );
      failed++;
      continue;
    }

    try {
      const transfer = await stripe.transfers.retrieve(row.stripeTransferId);
      const eventType = transfer.reversed ? "transfer.reversed" : "transfer.created";
      await handleReferralTransferWebhook(transfer, eventType);
      reconciled++;
    } catch (err) {
      console.error(
        `[referral-withdrawal-reconcile] failed for withdrawal ${row.id}:`,
        err,
      );
    }
  }

  return { failed, reconciled };
}
