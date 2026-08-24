/**
 * Escrow payout EMERGENCY STOP — the kill switch.
 *
 * ONE question, asked at the POINT OF DISPATCH: "may this specific payment
 * leave right now?" Every escrow rail that can move Ripple's own money asks it
 * immediately before the send, so an already-running tick STOPS PAYING rather
 * than draining to completion.
 *
 * ─── Where it is enforced ────────────────────────────────────────────────
 *   • lib/escrow/disburse.ts — inside the per-candidate loop of ALL THREE
 *     rails (`dispatchConnectLeg`, `dispatchWiseLeg`, `dispatchPayPalLeg`),
 *     as the FIRST statement for each candidate. Sits adjacent to (and
 *     immediately before) #1039's `payoutAlreadyLedgered` pre-send refusal.
 *   • worker/escrow-disburse.ts — a cheap tick-level early-out. This is an
 *     OPTIMIZATION ONLY, never the guarantee: a tick that has already begun
 *     is stopped by the per-candidate checks, not by this one.
 *   • lib/escrow/maturity-dispatch.ts (`assertEscrowMaturityDispatchAllowed`)
 *     — the escrow-backed maturity "Pay Now" path, which dispatches a real
 *     platform-credentialed Wise transfer straight from a brand's click and
 *     therefore bypasses the worker entirely.
 *
 * ─── Maximum delay between flipping it and the next send being refused ───
 * ONE PAYMENT. The state is read FRESH from Postgres for every candidate with
 * NO caching whatsoever (see `readKillSwitch`), so the only send that can
 * still go out after the flip is the one whose provider HTTP call was already
 * in flight — which no design can recall. In wall-clock terms that is the
 * duration of a single Wise/PayPal/Stripe call (seconds), NOT the 5-minute
 * tick interval and NOT a cache TTL.
 *
 * This is why the check is per-candidate rather than per-leg: a leg can hold
 * 50 creators and each send is a multi-second external call, so a per-leg
 * check would let the whole leg drain after the flip. One extra indexed
 * single-row read per payment is free next to the HTTP call it guards.
 *
 * ─── Why Postgres and not Redis ──────────────────────────────────────────
 * Both satisfy "runtime-readable, no deploy". Postgres wins on FATE SHARING.
 * The disburse path already REQUIRES this exact database for every claim
 * (`claimPayment`), every duplicate check (`payoutAlreadyLedgered`), every
 * headroom read and every ledger post. So the store cannot be down while
 * money is still moving — if Postgres is unreachable, nothing pays anyway.
 * Redis would have introduced a NEW failure mode that does not exist today:
 * brake unreadable WHILE payouts still flow, forcing a genuinely lossy
 * fail-open/fail-closed choice. Choosing the store the money path already
 * depends on makes most of that dilemma disappear rather than answering it.
 *
 * ─── Fail-safe direction when the store read fails ───────────────────────
 * A read can still fail in isolation (pool timeout, statement timeout, a
 * transient blip) while other queries succeed. For that narrow window the
 * direction is:
 *
 *   DEFAULT: FAIL OPEN — keep paying, and raise a CRITICAL alert.
 *   LATCHED: FAIL CLOSED — if THIS PROCESS has already observed the switch
 *            ENGAGED, a subsequent read failure keeps refusing.
 *
 * The argument for fail-open by default: this is an emergency BRAKE, not a
 * correctness gate. Every correctness gate in the money path is separate and
 * already fails closed on its own — the duplicate-ledger refusal, the atomic
 * claim, the reservation-headroom check, the destination digest, the
 * live/sandbox coherence assertions. Making the brake fail closed too would
 * mean a transient Postgres blip freezes ALL creator payments platform-wide,
 * which is a self-inflicted outage far more likely than the scenario it would
 * protect against (a read that fails at the exact moment an operator wanted a
 * stop they have not yet flipped).
 *
 * The argument for the LATCH: pure fail-open has one genuinely bad property —
 * during a real incident, when you have engaged the brake AND the database is
 * under stress, the brake would silently RELEASE at exactly the worst moment.
 * The latch removes that: once a process has SEEN the switch engaged, it keeps
 * refusing through read failures. It is cleared only by a SUCCESSFUL read
 * observing `engaged = false`, so disengaging still needs no deploy — which is
 * the property that makes the latch safe to have at all.
 *
 * Both directions alert CRITICAL. An unreadable brake is itself an incident.
 */
import { prisma } from "@/lib/prisma";
import { recordAlert, resolveAlert, resolveAlertClass } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

/** The singleton row id. There is only ever one. */
export const ESCROW_KILL_SWITCH_ID = "default";

/**
 * The refusal reason persisted / reported when the switch stops a payment.
 * Deliberately explicit so an operator can tell it apart from a provider
 * rejection or the duplicate-ledger refusal at a glance.
 */
export const KILL_SWITCH_REFUSAL =
  "Escrow payout kill switch is ENGAGED — refusing to dispatch";

/** Current state of the switch as last read from the store. */
export interface EscrowKillSwitchState {
  engaged: boolean;
  reason: string | null;
  engagedBy: string | null;
  engagedAt: Date | null;
}

/** A refusal decision. `null` from `checkEscrowKillSwitch` means "may send". */
export interface EscrowKillSwitchRefusal {
  /** Human-readable, safe to persist as a Payment.failureReason. */
  reason: string;
  /** True when refusing because the STORE READ FAILED and this process had
   *  previously observed the switch engaged (the latch), rather than because
   *  a successful read said engaged. */
  latched: boolean;
  /** The store error message, when the refusal came from the latch. */
  storeError?: string;
  state: EscrowKillSwitchState;
}

const DISENGAGED: EscrowKillSwitchState = {
  engaged: false,
  reason: null,
  engagedBy: null,
  engagedAt: null,
};

// ─── Per-process observation state ───────────────────────────────────────
// Deliberately module-level and per-process: each Railway worker replica and
// each Vercel lambda keeps its own. That is correct for a latch whose whole
// purpose is "what has THIS process seen", and it is why the latch can only
// ever make a process MORE conservative than the store, never less.

/** Set once this process observes `engaged = true`; cleared by a successful
 *  read observing `engaged = false`. Drives the fail-CLOSED-on-error branch. */
let latchedEngaged = false;

/** The `engagedAt` of the engagement episode this process has already
 *  alerted on, so one engagement produces one alert per process instead of
 *  one per refused payment. A NEW engagement (different `engagedAt`)
 *  re-alerts. */
let alertedEngagementKey: string | null = null;

/** True once we have alerted about the CURRENT run of store-read failures;
 *  reset by any successful read, so each new outage alerts again. */
let alertedStoreFailure = false;

/**
 * Test-only reset of the per-process observation state (latch + alert
 * de-duplication). Production never calls this — module state is meant to
 * live for the life of the process.
 */
export function __resetEscrowKillSwitchStateForTests(): void {
  latchedEngaged = false;
  alertedEngagementKey = null;
  alertedStoreFailure = false;
}

/**
 * Read the switch straight from Postgres. NO CACHE, deliberately — this is
 * the emergency brake, and a cache TTL is exactly the delay the whole feature
 * exists to avoid. One indexed single-row primary-key lookup.
 *
 * An ABSENT row means NOT ENGAGED: the migration deliberately seeds nothing,
 * so shipping this feature cannot halt payouts on its own.
 */
export async function readEscrowKillSwitch(): Promise<EscrowKillSwitchState> {
  const row = await prisma.escrowKillSwitch.findUnique({
    where: { id: ESCROW_KILL_SWITCH_ID },
  });
  if (!row) return { ...DISENGAGED };
  return {
    engaged: row.engaged,
    reason: row.reason ?? null,
    engagedBy: row.engagedBy ?? null,
    engagedAt: row.engagedAt ?? null,
  };
}

/**
 * THE dispatch gate. Returns `null` when this payment may be sent, or an
 * `EscrowKillSwitchRefusal` when it must not be.
 *
 * Call this as the FIRST statement for each candidate, BEFORE the atomic
 * claim — a refusal must leave the Payment completely untouched (still
 * PENDING/APPROVED, reservation still OPEN and still holding this creator's
 * cents), so the very next tick pays it normally once the switch is lifted
 * with ZERO operator cleanup. Refusing AFTER the claim would leave the row
 * FAILED and require someone to walk it back to PENDING by hand, which is
 * precisely the half-claimed state a kill switch must not create.
 *
 * @param ctx  Identifies what is being refused, for the alert's entity
 *             scoping. `entityType`/`entityId` follow the repo convention of
 *             scoping per (payCycle, rail) so repeated ticks DEDUPE through
 *             recordAlert's fingerprint throttle instead of flooding.
 */
/**
 * Throttle for the paired CLOSE below. A successful read happens on every
 * payout attempt; the resolve only needs to run occasionally to retire a row.
 * Deliberately NOT the `alertedStoreFailure` latch — that is per-process, so a
 * replica that never saw the failure would never close the other replica's row.
 */
let lastUnreadableResolveAt = 0;
const UNREADABLE_RESOLVE_INTERVAL_MS = 5 * 60 * 1000;

export async function checkEscrowKillSwitch(ctx: {
  rail: string;
  entityType: string;
  entityId: string;
  /** Extra alert context (payCycleId, paymentId, ...). */
  context?: Record<string, unknown>;
}): Promise<EscrowKillSwitchRefusal | null> {
  let state: EscrowKillSwitchState;
  try {
    state = await readEscrowKillSwitch();
  } catch (err: unknown) {
    const storeError = err instanceof Error ? err.message : "unknown kill-switch store error";
    return handleStoreFailure(ctx, storeError);
  }

  // A successful read is ALSO the paired CLOSE for ESCROW_KILL_SWITCH_UNREADABLE
  // — it re-evaluates that alert's exact condition ("the store cannot be read")
  // and finds it false. Class-scoped because the alert fingerprints on the
  // (payCycle, rail) that happened to be in flight when the read failed: a
  // later success for a DIFFERENT entity can never name that fingerprint, so
  // `resolveAlert` would leave the CRITICAL open forever. Closing a CRITICAL is
  // legitimate on a measured condition; see lib/alerts/recovery.ts for why the
  // weaker "a job succeeded" signal is not allowed to.
  if (Date.now() - lastUnreadableResolveAt >= UNREADABLE_RESOLVE_INTERVAL_MS) {
    lastUnreadableResolveAt = Date.now();
    void resolveAlertClass({
      source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
      code: ALERT_CODES.ESCROW_KILL_SWITCH_UNREADABLE,
    });
  }

  // A successful read is authoritative in BOTH directions: it sets the latch
  // when engaged and CLEARS it when not. Clearing on a successful
  // disengaged-read is what keeps "disengage without a deploy" true.
  if (!state.engaged) {
    latchedEngaged = false;
    alertedStoreFailure = false;
    alertedEngagementKey = null;
    return null;
  }

  latchedEngaged = true;
  alertedStoreFailure = false;
  await alertEngaged(ctx, state);

  return {
    reason: buildRefusalReason(state),
    latched: false,
    state,
  };
}

/** The store read threw. Fail OPEN by default, CLOSED if latched — always alert. */
async function handleStoreFailure(
  ctx: { rail: string; entityType: string; entityId: string; context?: Record<string, unknown> },
  storeError: string,
): Promise<EscrowKillSwitchRefusal | null> {
  const refusing = latchedEngaged;

  if (!alertedStoreFailure) {
    alertedStoreFailure = true;
    await recordAlert({
      severity: "CRITICAL",
      source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
      code: ALERT_CODES.ESCROW_KILL_SWITCH_UNREADABLE,
      message:
        `Escrow payout KILL SWITCH could not be read (rail ${ctx.rail}): ${storeError}. ` +
        (refusing
          ? `This process had already observed the switch ENGAGED, so it is FAILING CLOSED ` +
            `— escrow payouts stay refused until a successful read says otherwise.`
          : `FAILING OPEN — escrow payouts CONTINUE, because a transient store blip must not ` +
            `freeze every creator payment and the correctness gates (duplicate-ledger refusal, ` +
            `atomic claim, headroom, destination digest) are independent and still enforced. ` +
            `If you need payouts stopped RIGHT NOW and this alert is firing, stop the Railway ` +
            `Scheduler-Poster service.`),
      entityType: ctx.entityType,
      entityId: ctx.entityId,
      context: { ...(ctx.context ?? {}), rail: ctx.rail, storeError, failingClosed: refusing },
    });
  }

  if (!refusing) return null;

  return {
    reason: `${KILL_SWITCH_REFUSAL} (latched: the switch was observed engaged and the store is now unreadable — ${storeError})`,
    latched: true,
    storeError,
    state: { ...DISENGAGED, engaged: true },
  };
}

/** One CRITICAL alert per engagement episode per process. */
async function alertEngaged(
  ctx: { rail: string; entityType: string; entityId: string; context?: Record<string, unknown> },
  state: EscrowKillSwitchState,
): Promise<void> {
  const key = `${state.engagedAt?.toISOString() ?? "unknown"}:${ctx.entityType}:${ctx.entityId}:${ctx.rail}`;
  if (alertedEngagementKey === key) return;
  alertedEngagementKey = key;

  await recordAlert({
    severity: "CRITICAL",
    source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
    code: ALERT_CODES.ESCROW_KILL_SWITCH_ENGAGED,
    message:
      `Escrow payout KILL SWITCH is ENGAGED — REFUSED to dispatch on rail ${ctx.rail}. ` +
      `Engaged by ${state.engagedBy ?? "unknown"} at ` +
      `${state.engagedAt?.toISOString() ?? "unknown time"}` +
      (state.reason ? ` — "${state.reason}"` : "") +
      `. No money left Ripple on this leg; every refused payment is untouched ` +
      `(still PENDING, reservation still OPEN) and pays automatically once the switch ` +
      `is disengaged. Disengage with: npx tsx scripts/escrow-kill-switch.ts off --actor "<you>"`,
    entityType: ctx.entityType,
    entityId: ctx.entityId,
    context: {
      ...(ctx.context ?? {}),
      rail: ctx.rail,
      engagedBy: state.engagedBy,
      engagedAt: state.engagedAt?.toISOString() ?? null,
      killSwitchReason: state.reason,
    },
  });
}

function buildRefusalReason(state: EscrowKillSwitchState): string {
  const who = state.engagedBy ? ` by ${state.engagedBy}` : "";
  const why = state.reason ? `: ${state.reason}` : "";
  return `${KILL_SWITCH_REFUSAL} (engaged${who}${why})`;
}

// ─── Operator surface ────────────────────────────────────────────────────

/**
 * ENGAGE or DISENGAGE the switch. Backs `scripts/escrow-kill-switch.ts`;
 * safe to call from an admin route if one is ever added.
 *
 * ENGAGE raises the CRITICAL. DISENGAGE **resolves that same row** rather
 * than recording against it.
 *
 * Why not record on disengage too: `recordAlert`'s fingerprint is
 * `sha256(source:code[:entityType:entityId])` and carries no direction, so a
 * disengage recorded under ESCROW_KILL_SWITCH_ENGAGED lands on the SAME
 * fingerprint the engage raised. It therefore re-opened (or held open) the
 * CRITICAL it was supposed to close, and a platform that had been resumed
 * showed a stuck CRITICAL forever. An alert channel that cries about a
 * problem you already fixed trains the reader to dismiss it; this repo's
 * registry already records SCRAPE_PROVIDER_PAYMENT_REQUIRED being "ignored
 * for 422 occurrences while Instagram scraping was, in fact, dead."
 *
 * "Who restarted payouts" is still recorded — it lands on the resolved row's
 * `resolvedBy`, together with the disengage reason. That keeps ONE row per
 * engagement episode telling the whole story (raised by X at T, cleared by Y),
 * instead of a second always-open INFO row that would have exactly the same
 * never-closes disease as the bug being fixed here.
 *
 * SCOPE: the resolve mirrors the engage's tuple byte for byte — source
 * ESCROW_DISBURSEMENT, code ESCROW_KILL_SWITCH_ENGAGED, entityType
 * "escrowKillSwitch", entityId ESCROW_KILL_SWITCH_ID (the singleton). It does
 * NOT touch the per-(payCycle, rail) refusal rows raised by `alertEngaged` at
 * dispatch time: those are different fingerprints recording that specific
 * money was specifically refused, and clearing them from here would dismiss a
 * stuck-money alert this function knows nothing about.
 *
 * IDEMPOTENT in both directions: `resolveAlert` only flips rows that are
 * currently open, so a second disengage (or a disengage that was never
 * preceded by an engage) resolves 0 rows and is a no-op.
 */
export async function setEscrowKillSwitch(params: {
  engaged: boolean;
  /** Who is doing this — an admin User.id, or an actor label like "cli:ops". */
  actor: string;
  reason?: string;
}): Promise<EscrowKillSwitchState> {
  const now = new Date();
  const row = await prisma.escrowKillSwitch.upsert({
    where: { id: ESCROW_KILL_SWITCH_ID },
    create: {
      id: ESCROW_KILL_SWITCH_ID,
      engaged: params.engaged,
      reason: params.reason ?? null,
      engagedBy: params.actor,
      engagedAt: params.engaged ? now : null,
    },
    update: {
      engaged: params.engaged,
      reason: params.reason ?? null,
      engagedBy: params.actor,
      // Only stamp engagedAt when ENGAGING — on disengage it stays as the
      // "last engaged at" marker for the audit trail.
      ...(params.engaged ? { engagedAt: now } : {}),
    },
  });

  // Alert bookkeeping runs AFTER the upsert has committed, and cannot fail
  // the switch operation: both recordAlert and resolveAlert are contractually
  // non-throwing and self-bounded, and the .catch() is belt-and-braces so
  // alert hygiene can never turn an emergency stop (or a resume) into a throw.
  if (params.engaged) {
    await recordAlert({
      severity: "CRITICAL",
      source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
      code: ALERT_CODES.ESCROW_KILL_SWITCH_ENGAGED,
      message:
        `Escrow payout KILL SWITCH ENGAGED by ${params.actor}` +
        (params.reason ? ` - "${params.reason}"` : "") +
        `. ALL escrow payout dispatch (Connect, Wise, PayPal, and escrow-backed maturity ` +
        `Pay Now) is now REFUSED at the point of send. Refused payments stay PENDING and ` +
        `resume automatically on disengage.`,
      entityType: "escrowKillSwitch",
      entityId: ESCROW_KILL_SWITCH_ID,
      context: {
        engaged: true,
        actor: params.actor,
        reason: params.reason ?? null,
      },
    });
  } else {
    await resolveAlert({
      source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
      code: ALERT_CODES.ESCROW_KILL_SWITCH_ENGAGED,
      entityType: "escrowKillSwitch",
      entityId: ESCROW_KILL_SWITCH_ID,
      resolvedBy: buildDisengageAudit(params.actor, params.reason),
    }).catch(() => {
      // Belt-and-braces; see the comment above.
    });
  }

  return {
    engaged: row.engaged,
    reason: row.reason ?? null,
    engagedBy: row.engagedBy ?? null,
    engagedAt: row.engagedAt ?? null,
  };
}

/**
 * The audit label stamped on the resolved row: who resumed payouts, and why.
 * This is the disengage half of the audit trail that used to live in a second
 * (self-defeating) CRITICAL. Clipped so a pasted incident dump cannot blow up
 * the column.
 */
function buildDisengageAudit(actor: string, reason?: string): string {
  const label =
    `disengaged by ${actor}` + (reason ? `: ${reason}` : "");
  return label.length <= 240 ? label : label.slice(0, 240);
}
