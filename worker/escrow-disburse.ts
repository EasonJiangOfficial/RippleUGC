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
import { checkEscrowKillSwitch } from "@/lib/escrow/kill-switch";

export interface EscrowDisburseTickResult {
  scanned: number;
  processed: number;
  results: DisburseEscrowCycleResult[];
  /** true when this tick refused to run at all due to an incoherent
   * live/sandbox platform-credential config (H11/M16 boot assertion). */
  haltedByCoherenceCheck: boolean;
  /** true when the escrow payout EMERGENCY STOP (lib/escrow/kill-switch.ts)
   * was engaged at the top of this tick, so no cycle was even scanned. */
  haltedByKillSwitch: boolean;
  /**
   * Reservations this tick deliberately did NOT look at because it had already
   * tried them in the current pass and they were still OPEN afterwards. See
   * {@link deferredThisPass}. Reported so a heartbeat can distinguish "nothing
   * to pay" from "the window is full of rows that never resolve".
   */
  deferred: number;
}

/**
 * Bounded per tick so one slow/huge run can't monopolize the worker loop —
 * an OPEN reservation that still has money to move stays OPEN, and the
 * next tick (ordered oldest-first) picks it back up.
 */
const MAX_PER_TICK = 50;

/**
 * ⛔ HEAD-OF-LINE STARVATION, AND WHY THIS SET EXISTS.
 *
 * The window below is `status: OPEN`, `take: 50`, `orderBy: createdAt asc` —
 * UNCONDITIONAL and oldest-first. Several of `disburseEscrowCycle`'s refusal
 * branches leave the reservation OPEN with no backoff and no dead-letter
 * (ACCOUNT_ENVIRONMENT_MISMATCH, DESTINATION_DRIFT, NO_ELIGIBLE_LEGS). So 50
 * permanently-stuck reservations older than a healthy one PIN the window: the
 * healthy cycle is never even SELECTED, on this tick or any future tick, no
 * creator on it is ever paid, and the tick reported `scanned: 50, processed: 50`
 * every five minutes — a figure that reads like full coverage.
 *
 * `EscrowReservation` has no `updatedAt` / `lastAttemptedAt` column to order by
 * and adding one is a migration this unit does not own, so fairness is kept in
 * process: a cycle attempted in this PASS that is still OPEN afterwards is
 * excluded from the next tick's window, and the pass RESETS once the exclusion
 * empties the window — a plain round-robin over passes. `lib/editor/request-sweep.ts`
 * states and honours the same rule for its own bounded read.
 *
 * ⚠️ ponytail: per-process, so N replicas each run their own rotation and the
 * guarantee is "every reservation is reached within a bounded number of ticks",
 * not "exactly once per pass". That is the property the defect needed; a
 * cross-replica version wants the schema column, not a distributed lock.
 * Bounded by the number of OPEN reservations and cleared every pass.
 */
const deferredThisPass = new Set<string>();

/** Hard ceiling so a pathological backlog cannot grow this without bound. */
const MAX_DEFERRED_TRACKED = 5_000;

export async function runEscrowDisburseTick(): Promise<EscrowDisburseTickResult> {
  // ── EMERGENCY STOP, tick-level early-out ────────────────────────────────
  // An OPTIMIZATION, never the guarantee. The real enforcement lives at the
  // point of dispatch inside every rail's per-candidate loop
  // (lib/escrow/disburse.ts), because a check ONLY here would let a tick that
  // is already in flight keep paying every one of its 50 reservations after
  // the switch was flipped. This one exists so an engaged switch costs a
  // single indexed read per tick instead of a full scan + partition, and so
  // the alert feed keeps showing that payouts are still stopped.
  const stopped = await checkEscrowKillSwitch({
    rail: "ALL",
    entityType: "worker",
    entityId: "escrow-disburse-tick",
  });
  if (stopped) {
    return {
      scanned: 0,
      processed: 0,
      results: [],
      haltedByCoherenceCheck: false,
      haltedByKillSwitch: true,
      deferred: deferredThisPass.size,
    };
  }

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
    return {
      scanned: 0,
      processed: 0,
      results: [],
      haltedByCoherenceCheck: true,
      haltedByKillSwitch: false,
      deferred: deferredThisPass.size,
    };
  }

  const readWindow = () =>
    prisma.escrowReservation.findMany({
      where: {
        status: "OPEN",
        ...(deferredThisPass.size > 0
          ? { payCycleId: { notIn: [...deferredThisPass] } }
          : {}),
      },
      select: { payCycleId: true },
      take: MAX_PER_TICK,
      orderBy: { createdAt: "asc" },
    });

  const deferredAtStart = deferredThisPass.size;
  let openReservations = await readWindow();
  if (openReservations.length === 0 && deferredThisPass.size > 0) {
    // The pass has covered every OPEN reservation at least once — start the
    // next one. Without this reset a permanently-stuck backlog would eventually
    // exclude everything and the tick would go quiet.
    deferredThisPass.clear();
    openReservations = await readWindow();
  }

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

  // Anything this tick touched that is STILL OPEN goes to the back of the pass,
  // so the next tick's window reaches rows behind it. A reservation that
  // RESOLVED is simply no longer OPEN and never enters the set.
  if (openReservations.length > 0 && deferredThisPass.size < MAX_DEFERRED_TRACKED) {
    const stillOpen = await prisma.escrowReservation.findMany({
      where: {
        status: "OPEN",
        payCycleId: { in: openReservations.map((r) => r.payCycleId) },
      },
      select: { payCycleId: true },
    });
    for (const r of stillOpen) deferredThisPass.add(r.payCycleId);
  }

  return {
    scanned: openReservations.length,
    processed: results.length,
    results,
    haltedByCoherenceCheck: false,
    haltedByKillSwitch: false,
    deferred: deferredAtStart,
  };
}
