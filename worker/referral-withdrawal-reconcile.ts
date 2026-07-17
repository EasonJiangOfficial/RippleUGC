/**
 * Referral withdrawal reconciliation — recover stuck PROCESSING withdrawals.
 */
import { prisma } from "@/lib/prisma";
import { stripe } from "@/lib/stripe";
import {
  handleReferralTransferWebhook,
  markUnsentWithdrawalFailed,
  referralTransferGroup,
} from "@/lib/referral/withdraw";

const STUCK_THRESHOLD_MS = 30 * 60 * 1000;

/**
 * Codex D6 — before failing a PROCESSING withdrawal that has no stripeTransferId,
 * search Stripe by the withdrawal's transfer_group. A null stripeTransferId does
 * NOT prove no transfer exists: the transfer could have been created and the
 * follow-up DB write that stamps stripeTransferId lost (crash / indeterminate
 * error / swallowed update failure). Blindly marking such a row FAILED releases
 * the commission claims (withdrawalId → null), and a future withdrawal re-pays
 * commissions Stripe already transferred — a double-pay. So we adopt any transfer
 * Stripe reports for this transfer_group before allowing the fail path.
 *
 * Returns the adopted transfer id when found (already reconciled via the webhook
 * handler), or null when Stripe reports NO transfer for the group (safe to fail).
 */
async function findExistingReferralTransfer(
  withdrawalId: string,
): Promise<string | null> {
  const transferGroup = referralTransferGroup(withdrawalId);
  // transfer_group is unique per withdrawal; a single page (100) is plenty.
  const list = await stripe.transfers.list({
    transfer_group: transferGroup,
    limit: 100,
  });
  const match = list.data.find(
    (t) =>
      t.metadata?.type === "referral_withdrawal" &&
      t.metadata?.referralWithdrawalId === withdrawalId,
  );
  if (!match) return null;
  const eventType = match.reversed ? "transfer.reversed" : "transfer.created";
  await handleReferralTransferWebhook(match, eventType);
  return match.id;
}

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
      // Codex D6 — do NOT blind-fail. A null id can mean the transfer was created
      // but its id-stamp write was lost. Search Stripe by transfer_group first;
      // only fail when Stripe confirms NO transfer exists for this withdrawal.
      try {
        const adopted = await findExistingReferralTransfer(row.id);
        if (adopted) {
          reconciled++;
          continue;
        }
      } catch (err) {
        // The Stripe lookup itself failed — we cannot prove the transfer does
        // NOT exist, so we must NOT fail-and-release. Leave PROCESSING; the next
        // reconcile pass retries.
        console.error(
          `[referral-withdrawal-reconcile] transfer_group lookup failed for withdrawal ${row.id} — leaving PROCESSING:`,
          err,
        );
        continue;
      }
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
