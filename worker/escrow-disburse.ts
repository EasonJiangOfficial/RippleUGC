/**
 * Escrow epic (U4) — worker tick: finds every OPEN `EscrowReservation` and
 * runs the disbursement router (lib/escrow/disburse.ts) against its cycle.
 *
 * Worker-only (Railway) — imports ONLY from lib/escrow/disburse.ts (an
 * app-safe module with no worker-only imports), so this file itself must
 * never be imported from the Next.js app (see CLAUDE.md: "Worker runs
 * separately on Railway — never import worker code into Next.js app").
 * Register the tick from worker/index.ts's existing interval-poll pattern,
 * the same way `runWiseBatchStrandObserver` / the Connect fund/transfer
 * ticks are wired.
 */
import { prisma } from "@/lib/prisma";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { disburseEscrowCycle, type DisburseEscrowCycleResult } from "@/lib/escrow/disburse";
import { checkPlatformCredentialModeCoherence } from "@/lib/escrow/treasury";

export interface EscrowDisburseTickResult {
  scanned: number;
  processed: number;
  results: DisburseEscrowCycleResult[];
  /** true when this tick refused to run at all due to an incoherent
   * live/sandbox platform-credential config (H11/M16 boot assertion). */
  haltedByCoherenceCheck: boolean;
}

/**
 * Bounded per tick so one slow/huge run can't monopolize the worker loop —
 * an OPEN reservation that still has money to move stays OPEN, and the
 * next tick (ordered oldest-first) picks it back up.
 */
const MAX_PER_TICK = 50;

export async function runEscrowDisburseTick(): Promise<EscrowDisburseTickResult> {
  // H11/M16: assert platform-credential live/sandbox coherence at the start
  // of every tick (this worker's "boot" for each processing pass). An
  // incoherent config would otherwise silently route every real
  // disbursement to the wrong PayPal environment — refuse the WHOLE tick
  // (not just the PayPal leg) so the failure is loud and impossible to miss
  // in the alert feed, rather than only surfacing per-cycle.
  const coherence = checkPlatformCredentialModeCoherence();
  if (!coherence.coherent) {
    await recordAlert({
      severity: "CRITICAL",
      source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
      code: ALERT_CODES.ESCROW_PAYOUT_HELD,
      message:
        `Escrow disbursement tick REFUSED to run: live/sandbox mode MISMATCH — app ` +
        `PAYMENT_MODE is "${coherence.appMode}" but PLATFORM_PAYPAL_MODE resolves ` +
        `"${coherence.platformMode}". Fix the env config before any escrow cycle can disburse.`,
      entityType: "worker",
      entityId: "escrow-disburse-tick",
      context: coherence,
    });
    return { scanned: 0, processed: 0, results: [], haltedByCoherenceCheck: true };
  }

  const openReservations = await prisma.escrowReservation.findMany({
    where: { status: "OPEN" },
    select: { payCycleId: true },
    take: MAX_PER_TICK,
    orderBy: { createdAt: "asc" },
  });

  const results: DisburseEscrowCycleResult[] = [];
  for (const { payCycleId } of openReservations) {
    try {
      // Per-cycle failure isolation — one cycle throwing must never stop
      // the tick from processing the rest.
      const result = await disburseEscrowCycle(payCycleId);
      results.push(result);
    } catch (err: unknown) {
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: `Escrow disbursement tick threw for cycle ${payCycleId}: ${
          err instanceof Error ? err.message : "unknown error"
        }`,
        error: err,
        entityType: "payCycle",
        entityId: payCycleId,
      });
    }
  }

  return {
    scanned: openReservations.length,
    processed: results.length,
    results,
    haltedByCoherenceCheck: false,
  };
}
