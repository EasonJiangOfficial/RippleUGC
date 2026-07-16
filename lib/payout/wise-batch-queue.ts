/**
 * Leaf module for the Wise batch-payout queue: the JobData shape and the enqueue
 * helper only. Kept dependency-free (imports just the queue) so the Next.js app —
 * specifically pay-cycle-service's close path — can enqueue a batch WITHOUT pulling
 * in the heavy batch-execution graph (Wise HTTP client, sendWisePayout) that lives
 * in `wise-batch.ts` and runs on the worker.
 */
import { wiseBatchPayoutQueue } from "@/lib/queue";

/**
 * The sentinel `Payment.provider` value marking a Payment row as Wise-batch-routed.
 * Unlike the Connect sentinel this does NOT block the manual Wise "Pay Now" lane
 * (that lane's atomic claim allows `provider IN (null, WISE)`); mutual exclusion
 * between the batch and a manual Pay-Now is enforced by the status-based atomic
 * claim (PENDING/APPROVED → SENT), so exactly one of them can ever settle a row.
 * Its role here is to (a) MARK the cycle WISE-routed for the strand observer and
 * (b) let the batch load exactly its own rows (`provider IN (null, WISE)`).
 */
export const WISE_PAYMENT_PROVIDER = "WISE";

export type WiseBatchJobData =
  | { kind: "batch"; payCycleId: string }
  | { kind: "track-payouts" }
  | { kind: "strand-recovery" };

/**
 * Enqueue the one-shot batch payout for a freshly CLOSED WISE-routed cycle. The
 * jobId dedups a double-close (BullMQ ignores a second add with the same jobId
 * while the first is active/waiting), so re-closing can never double-enqueue.
 */
export async function enqueueWiseBatchPayout(payCycleId: string): Promise<void> {
  await wiseBatchPayoutQueue.add(
    "batch",
    { kind: "batch", payCycleId },
    { jobId: `wise-batch-${payCycleId}` },
  );
}
