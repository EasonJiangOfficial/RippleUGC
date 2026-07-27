/**
 * Escrow epic (U4, round 2 — H9) — worker tick wrapping
 * lib/escrow/wise-reconcile.ts's AMBIGUOUS-outcome backstop.
 *
 * Worker-only (Railway); register alongside the escrow disburse tick
 * (worker/escrow-disburse.ts) in worker/index.ts's existing interval-poll
 * pattern — a SEPARATE tick from disbursement itself, mirroring how the
 * legacy Wise batch's hourly track backstop is a distinct tick from the
 * batch send job.
 */
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import {
  reconcileEscrowWiseAmbiguousPayouts,
  type WiseReconcileResult,
} from "@/lib/escrow/wise-reconcile";

export async function runEscrowWiseReconcileTick(): Promise<WiseReconcileResult> {
  try {
    return await reconcileEscrowWiseAmbiguousPayouts();
  } catch (err: unknown) {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
      code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
      message: `Escrow Wise reconcile tick threw: ${
        err instanceof Error ? err.message : "unknown error"
      }`,
      error: err,
      entityType: "worker",
      entityId: "escrow-wise-reconcile-tick",
    });
    return {
      scanned: 0,
      confirmed: 0,
      failed: 0,
      stillPending: 0,
      strandedNoProviderId: 0,
      skippedNotConfigured: false,
    };
  }
}
