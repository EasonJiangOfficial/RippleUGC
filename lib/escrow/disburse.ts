/**
 * Escrow epic (U4) — the disbursement router.
 *
 * For an escrow-enabled brand's CLOSED pay cycle with an OPEN
 * `EscrowReservation`, pays each positive-pay creator FROM RIPPLE-HELD
 * balances, honoring the creator's existing rail selection:
 *   - Connect: `createTransfer` (lib/stripe/connect.ts) — UNCHANGED. Connect
 *     transfers have always drawn from Ripple's own Stripe platform balance
 *     (spec §1.1/§1.2 — "Ripple in the middle" was already true for this
 *     rail); only the physical-balance PRE-CHECK below is new.
 *   - Wise: `sendWisePayoutWithCredentials` (lib/payout/wise-payouts.ts) —
 *     the SAME send flow as the brand-scoped batch, repointed to RIPPLE'S
 *     OWN Wise Business profile (lib/payout/platform-credentials.ts).
 *   - PayPal: `sendPayPalPayoutWithCredentials` (lib/payout/paypal-payouts.ts)
 *     — repointed the same way.
 *
 * Money-safety invariants this file enforces (adversarial-review target):
 *   1. Per-rail PHYSICAL balance pre-check BEFORE any leg's first send. A
 *      short/unverifiable/unconfigured rail HOLDS THE WHOLE LEG — no
 *      partial sends — with a recordAlert naming the exact shortfall. Other
 *      legs in the same cycle proceed independently.
 *   2. A creator payment is atomically CLAIMED (PENDING/APPROVED -> SENT)
 *      before any provider call, so two concurrent disbursement ticks can
 *      never double-send the same Payment.
 *   3. A PAYOUT ledger debit is posted ONLY after the provider confirms
 *      money moved. A leg-level reservation-headroom pre-check (in addition
 *      to the physical-balance check) means the common case never posts a
 *      PAYOUT without room for its PAYOUT_FEE in the SAME atomic ledger
 *      transaction; the rare-race fallback (below) still never leaves a
 *      real payout with ZERO ledger trace.
 *   4. Every failure path either (a) never claimed the row (nothing to
 *      undo), or (b) reverts the claim to FAILED and leaves the reservation
 *      COMPLETELY UNTOUCHED — still OPEN, still holding that creator's
 *      cents reserved — so a future retry can still pay them from the SAME
 *      reservation, or (c) for a WISE AMBIGUOUS or PAYPAL
 *      INDETERMINATE/DUPLICATE outcome, leaves the row SENT for reconciliation
 *      (money's fate is genuinely unknown — never guessed) with its
 *      PaymentTransaction stamped FUNDING_INDETERMINATE and NO ledger entry
 *      posted. This router NEVER calls `releaseEscrowReservation` — a
 *      release is TERMINAL (moves cents back to `availableCents`, spendable
 *      by ANY future cycle, not just a retry of this one) and is out of
 *      scope for this per-tick dispatcher; see the PR description.
 *   5. Every consuming write to `EscrowAccount.reservedCents` happens
 *      EXCLUSIVELY through `postLedgerEntry`'s PAYOUT/PAYOUT_FEE branch
 *      (lib/escrow/ledger.ts, which internally delegates to
 *      `consumeEscrowReservationInTx`) — this file never calls any
 *      standalone reservation-consuming primitive directly.
 *   6. The payout LAUNCH GATE (lib/payout/launch-gate.ts) is consulted by the
 *      PAYPAL leg ONLY. `dispatchPayPalLeg` calls `resolveLaunchGateBlock`
 *      before any credential read or provider call; `dispatchConnectLeg`,
 *      `dispatchWiseLeg` and `partitionByRail` never call it and never have.
 *      This asymmetry is DELIBERATE, not an oversight: the owner has ruled that
 *      the Wise and Connect rails ship UNCAPPED and UNGATED, so for those two
 *      the launch gate is vestigial — do not "restore symmetry" by extending it
 *      to them. Where the gate does run, a block is a clean SKIP (a
 *      `LAUNCH_BLOCKED` leg hold), never a throw, so it cannot abort the other
 *      reservations in the same tick, and the reservation is left OPEN so a
 *      later tick pays the moment the gate re-opens.
 *
 *      (This slot previously claimed the gate was "enforced at the POINT OF
 *      DISPATCH" for the router as a whole. That was false for two of three
 *      rails. A wrong invariant in a money-path header is worse than none —
 *      the next reader trusts it — so it is corrected rather than deleted.)
 *
 * This router does NOT gate on `User.escrowEnabled` / the escrow allowlist
 * itself — it only ever runs against a PayCycle that already has an OPEN
 * `EscrowReservation`, which only exists because the close-time gate (U3)
 * admitted it. A cycle with no reservation is a no-op here (see
 * `disburseEscrowCycle`'s early return), so calling this on a legacy
 * (non-escrow) brand's cycle is always inert.
 */
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";
import { toNum } from "@/lib/money";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { postLedgerEntry, postLedgerEntryInTx } from "@/lib/escrow/ledger";
import { recordBrandDebt } from "@/lib/escrow/debt";
import { ESCROW_TX_OPTIONS } from "@/lib/escrow/tx";
import { parseWiseEmail, parseWisePayoutCurrency } from "@/lib/payout/wise-eligibility";
import { recipientFingerprint } from "@/lib/payout/recipient-fingerprint";
import { computePayoutDestinationDigest } from "@/lib/escrow/cycle-close";
import {
  sendWisePayoutWithCredentials,
  type WiseCredentials,
  type WiseProviderEnvironment,
} from "@/lib/payout/wise-payouts";
import {
  sendPayPalPayoutWithCredentials,
  type PayPalCredentials,
} from "@/lib/payout/paypal-payouts";
import { isUnresolvedPayPalSend } from "@/lib/payout/paypal-send-outcome";
import { FUNDING_INDETERMINATE } from "@/lib/payout-status";
import {
  getPlatformWiseCredentials,
  getPlatformPayPalCredentials,
} from "@/lib/payout/platform-credentials";
import {
  checkPlatformStripeBalance,
  checkPlatformWiseBalance,
  checkPlatformPayPalBalance,
  checkPlatformCredentialModeCoherence,
  checkEscrowAccountEnvironmentCoherence,
  type PhysicalBalanceCheck,
} from "@/lib/escrow/treasury";
import { createTransfer, transferIdempotencyKey } from "@/lib/stripe/connect";
import { CONNECT_PAYMENT_PROVIDER } from "@/lib/stripe/connect-constants";
import { payoutFeeCents } from "@/lib/stripe/connect-payouts-worker";
import { withTreasuryCheckLock } from "@/lib/escrow/disburse-lock";
import { checkEscrowKillSwitch } from "@/lib/escrow/kill-switch";
import {
  assertPayoutLaunchAllowed,
  PayoutLaunchBlockedError,
  type PayoutGateReason,
} from "@/lib/payout/launch-gate";

export type EscrowRail = "CONNECT" | "WISE" | "PAYPAL";

interface CandidatePayment {
  id: string;
  brandId: string;
  creatorId: string;
  amountCents: number;
  recipientName: string;
}

export interface LegHoldInfo {
  rail: EscrowRail;
  reason:
    | "SHORT"
    | "NOT_CONFIGURED"
    | "UNVERIFIABLE"
    | "PROVIDER_ERROR"
    | "RESERVATION_HEADROOM"
    /** The payout launch gate (lib/payout/launch-gate.ts) refuses this rail for
     *  this brand — see `gateReason` for the gate's own machine-readable code. */
    | "LAUNCH_BLOCKED"
    /** The escrow payout EMERGENCY STOP (lib/escrow/kill-switch.ts) is engaged,
     *  so at least one candidate on this leg was refused at the point of
     *  dispatch. Distinct from every other hold reason: nothing is wrong with
     *  the treasury, the reservation or the destination — an operator
     *  deliberately stopped payouts. See `killSwitchRefusedCount`. */
    | "KILL_SWITCH";
  requiredCents: number;
  availableCents: number | null;
  shortfallCents: number | null;
  /** Only set when `reason === "LAUNCH_BLOCKED"` AND the gate returned a
   *  decision: the gate's OWN machine-readable code (`NOT_ALLOWLISTED`, or
   *  `PAYPAL_BLOCKED` if a rail-level stop is ever reintroduced), carried
   *  through verbatim so the tick result and the alert report the same code the
   *  routes return. Absent when the gate could not be EVALUATED — see
   *  `gateError`, which is a fail-closed hold, not a policy decision. */
  gateReason?: Exclude<PayoutGateReason, "ALLOWED">;
  /** Only set when `reason === "LAUNCH_BLOCKED"` and the gate threw something
   *  that was NOT a policy decision (e.g. the SiteSettings read failed). The
   *  leg is held fail-closed and this carries why, so an unevaluable gate is
   *  never silently reported as a deliberate refusal. */
  gateError?: string;
}

export interface LegDispatchResult {
  rail: EscrowRail;
  candidateCount: number;
  candidateCents: number;
  paidCount: number;
  paidCents: number;
  feeCents: number;
  failedCount: number;
  held: LegHoldInfo | null;
  /**
   * How many candidates the EMERGENCY STOP refused at the point of dispatch.
   *
   * Deliberately NOT folded into `failedCount`: nothing failed. A refused
   * payment was never claimed, never sent and never ledgered — it is still
   * PENDING/APPROVED with its cents still reserved, and the next tick after
   * the switch is lifted pays it with no operator action. Counting it as a
   * failure would misreport a clean, intentional stop as a money incident.
   */
  killSwitchRefusedCount: number;
}

export interface DisburseEscrowCycleResult {
  payCycleId: string;
  reservationId: string | null;
  skipped: boolean;
  skipReason?:
    | "NO_RESERVATION"
    | "RESERVATION_NOT_OPEN"
    | "NO_CANDIDATES"
    | "ACCOUNT_ENVIRONMENT_MISMATCH"
    | "DESTINATION_DRIFT";
  legs: LegDispatchResult[];
  unresolvedCount: number;
}

const IDEMPOTENCY_PREFIX = "escrow-payout";

/** Sentinel `createdById` for audited ADJUSTMENT-shaped entries the router
 * posts on its OWN initiative (no human admin acted) — `createdById` is a
 * plain unconstrained string column (no FK to User), so this is safe. */
const ESCROW_SYSTEM_ACTOR_ID = "system:escrow-disburse";

function paymentPayoutKey(paymentId: string): string {
  return `${IDEMPOTENCY_PREFIX}:${paymentId}`;
}
function paymentPayoutFeeKey(paymentId: string): string {
  return `${IDEMPOTENCY_PREFIX}-fee:${paymentId}`;
}

function amountToCents(amount: unknown): number {
  return Math.round(toNum(amount as Parameters<typeof toNum>[0]) * 100);
}

/** Mirrors the inline parser in app/api/brand/payments/[id]/payout/paypal —
 * no shared export exists for it (only Wise's parseWiseEmail is exported),
 * so this is kept local and structurally identical. */
function parsePaypalEmail(encryptedDetails: string): string | undefined {
  try {
    const parsed = JSON.parse(decrypt(encryptedDetails));
    if (parsed && typeof parsed === "object") {
      const email = (parsed as { paypalEmail?: unknown }).paypalEmail;
      if (typeof email === "string" && email.trim().length > 0) {
        return email.trim();
      }
    }
  } catch {
    /* corrupted / undecryptable details -> treat as no email */
  }
  return undefined;
}

/**
 * A Wise-rail candidate: the base payment fields PLUS everything the Wise send
 * needs that only `CreatorPayoutInfo` knows — the destination email and the
 * creator's chosen DELIVERY currency.
 *
 * `targetCurrency` is carried HERE, on the candidate, for the same reason
 * `wiseEmail` is: `dispatchWiseLeg` never re-reads `CreatorPayoutInfo`, so a
 * field absent from this shape can never reach the provider call. Leaving it
 * out was exactly the bug — the escrow rails silently sent USD to every creator
 * who had chosen otherwise, because the projection dropped the choice before
 * the send could see it.
 *
 * `undefined` (the norm — every creator who has never picked a currency) is
 * passed straight through to `sendWisePayoutWithCredentials`, which resolves it
 * to USD along the byte-identical legacy code path. It is deliberately NOT
 * defaulted to "USD" here.
 */
type WiseCandidate = CandidatePayment & {
  wiseEmail?: string;
  targetCurrency?: string;
};

interface PartitionedCandidates {
  connect: CandidatePayment[];
  wise: WiseCandidate[];
  paypal: CandidatePayment[];
  unresolvedCount: number;
}

/**
 * Partition positive-pay creators by configured rail (spec §5 step 1):
 * Connect via `ConnectedPayoutAccount`, Wise/PayPal via `CreatorPayoutInfo`.
 * `CreatorPayoutInfo.method` takes priority when it names a rail with a
 * USABLE destination (a valid email) — that's the creator's explicit
 * choice (spec §1.5); a READY `ConnectedPayoutAccount` is the fallback. A
 * creator matching neither is left PENDING (today's "manual lane" outcome
 * for a creator with no payout method on file — unrelated to escrow).
 */
async function partitionByRail(
  payments: Array<{
    id: string;
    brandId: string | null;
    creatorId: string | null;
    amount: unknown;
    creator: { id: string; name: string | null; email: string } | null;
  }>,
  brandId: string,
): Promise<PartitionedCandidates> {
  const connect: CandidatePayment[] = [];
  const wise: WiseCandidate[] = [];
  const paypal: CandidatePayment[] = [];
  let unresolvedCount = 0;

  const eligible = payments.filter(
    (p) =>
      p.creatorId &&
      p.creator &&
      p.creatorId !== p.brandId &&
      amountToCents(p.amount) > 0,
  );
  if (eligible.length === 0) {
    return { connect, wise, paypal, unresolvedCount: 0 };
  }

  const creatorIds = eligible.map((p) => p.creatorId!) as string[];
  const [payoutInfos, connectedAccounts] = await Promise.all([
    prisma.creatorPayoutInfo.findMany({
      where: { brandId, creatorId: { in: creatorIds } },
    }),
    prisma.connectedPayoutAccount.findMany({
      where: { userId: { in: creatorIds }, status: "READY" },
    }),
  ]);
  const infoByCreator = new Map(payoutInfos.map((i) => [i.creatorId, i]));
  const readyConnectByCreator = new Set(connectedAccounts.map((a) => a.userId));

  for (const p of eligible) {
    const creatorId = p.creatorId!;
    const candidate: CandidatePayment = {
      id: p.id,
      brandId,
      creatorId,
      amountCents: amountToCents(p.amount),
      recipientName: p.creator!.name?.trim() || p.creator!.email || "Creator",
    };

    const info = infoByCreator.get(creatorId);
    if (info?.method === "WISE") {
      const wiseEmail = parseWiseEmail(info.details);
      if (wiseEmail) {
        wise.push({
          ...candidate,
          wiseEmail,
          // The creator's chosen DELIVERY currency, read from the SAME encrypted
          // blob the email came from via the shared helper the batch lane uses
          // (lib/payout/wise-batch.ts). `undefined` for a creator who never chose
          // one — which is the overwhelming majority and resolves to the exact
          // legacy USD -> USD send. Deliberately NOT part of the Wise ELIGIBILITY
          // rule or the recipient fingerprint: it changes what is DELIVERED, not
          // whether or where we pay.
          targetCurrency: parseWisePayoutCurrency(info.details),
        });
        continue;
      }
    } else if (info?.method === "PAYPAL") {
      const paypalEmail = parsePaypalEmail(info.details);
      if (paypalEmail) {
        paypal.push(candidate);
        (paypal[paypal.length - 1] as CandidatePayment & { paypalEmail?: string }).paypalEmail =
          paypalEmail;
        continue;
      }
    }

    if (readyConnectByCreator.has(creatorId)) {
      connect.push(candidate);
      continue;
    }

    unresolvedCount += 1;
  }

  return { connect, wise, paypal, unresolvedCount };
}

/** Sum of an EscrowReservation's remaining (unconsumed, unreleased) cents. */
async function getReservationRemaining(reservationId: string): Promise<number> {
  const r = await prisma.escrowReservation.findUniqueOrThrow({
    where: { id: reservationId },
  });
  return r.amountCents - r.consumedCents - r.releasedCents;
}

async function alertLegHeld(
  payCycleId: string,
  rail: EscrowRail,
  check: Extract<PhysicalBalanceCheck, { ok: false }>,
  requiredCents: number,
): Promise<LegHoldInfo> {
  const shortfallCents =
    check.reason === "SHORT" && check.availableCents !== null
      ? requiredCents - check.availableCents
      : null;
  const isTreasuryShort = check.reason === "SHORT";
  await recordAlert({
    severity: isTreasuryShort ? "CRITICAL" : "ERROR",
    source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
    code: isTreasuryShort ? ALERT_CODES.ESCROW_TREASURY_SHORT : ALERT_CODES.ESCROW_PAYOUT_HELD,
    message: isTreasuryShort
      ? `Escrow disbursement HELD for cycle ${payCycleId}, rail ${rail}: Ripple's physical balance ` +
        `is short by ${shortfallCents}c (need ${requiredCents}c, have ${check.availableCents}c). ` +
        `No creator in this leg was paid. Owner must rebalance Ripple treasury and retry.`
      : `Escrow disbursement HELD for cycle ${payCycleId}, rail ${rail}: ${check.reason}` +
        (check.error ? ` — ${check.error}` : "") +
        `. No creator in this leg was paid.`,
    entityType: "payCycle",
    entityId: payCycleId,
    context: {
      payCycleId,
      rail,
      requiredCents,
      availableCents: check.availableCents,
      shortfallCents,
      reason: check.reason,
      error: check.error ?? null,
    },
  });
  return {
    rail,
    reason: check.reason,
    requiredCents,
    availableCents: check.availableCents,
    shortfallCents,
  };
}

/**
 * The leg-level hold reported when the EMERGENCY STOP refused at least one
 * candidate on this leg (lib/escrow/kill-switch.ts).
 *
 * One alert per (payCycle, rail) — NOT one per refused payment. Each refusal
 * is individually correct but a 50-creator leg would otherwise write 50
 * CRITICALs every 5 minutes for as long as the switch stays engaged. Scoping
 * the entity per (payCycleId, rail) is the same convention
 * ESCROW_TREASURY_SHORT uses, so repeated ticks dedupe through recordAlert's
 * fingerprint throttle instead of flooding the feed.
 */
async function alertLegKillSwitched(
  payCycleId: string,
  rail: EscrowRail,
  requiredCents: number,
  refusedCount: number,
  refusalReason: string,
): Promise<LegHoldInfo> {
  const held: LegHoldInfo = {
    rail,
    reason: "KILL_SWITCH",
    requiredCents,
    availableCents: null,
    shortfallCents: null,
  };
  await recordAlert({
    severity: "CRITICAL",
    source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
    code: ALERT_CODES.ESCROW_KILL_SWITCH_ENGAGED,
    message:
      `Escrow disbursement REFUSED for cycle ${payCycleId}, rail ${rail}: ${refusalReason}. ` +
      `${refusedCount} payment(s) were refused at the point of dispatch — none was claimed, ` +
      `sent or ledgered, so every one is still PENDING with its cents still reserved and will ` +
      `pay on the next tick once the switch is disengaged.`,
    entityType: "payCycle",
    entityId: payCycleId,
    context: { payCycleId, rail, refusedCount, requiredCents, reason: "KILL_SWITCH" },
  });
  return held;
}

/**
 * Posts PAYOUT (+PAYOUT_FEE when feeCents>0) against the reservation,
 * atomically when possible. See the file-header invariant #3 note for why
 * the fallback exists: the leg-level headroom pre-check makes this the rare
 * path, not the common one.
 *
 * Round 2: `brandId` is NO LONGER a `postLedgerEntry` input (U1 now derives
 * it server-side from the account) — never passed here.
 */
async function postPayoutLedgerEntries(params: {
  payCycleId: string;
  escrowAccountId: string;
  reservationId: string;
  paymentId: string;
  amountCents: number;
  feeCents: number;
  rail: EscrowRail;
}): Promise<{ payoutPosted: boolean; feePosted: boolean }> {
  const payoutInput = {
    escrowAccountId: params.escrowAccountId,
    type: "PAYOUT" as const,
    amountCents: -params.amountCents,
    refType: "PAYOUT_TRANSFER",
    refId: params.paymentId,
    idempotencyKey: paymentPayoutKey(params.paymentId),
    memo: `Escrow disbursement (${params.rail}) — pay cycle ${params.payCycleId}`,
    reservationId: params.reservationId,
  };
  const feeInput =
    params.feeCents > 0
      ? {
          escrowAccountId: params.escrowAccountId,
          type: "PAYOUT_FEE" as const,
          amountCents: -params.feeCents,
          refType: "PAYOUT_TRANSFER",
          refId: params.paymentId,
          idempotencyKey: paymentPayoutFeeKey(params.paymentId),
          memo: `Escrow disbursement rail fee (${params.rail}) — pay cycle ${params.payCycleId}`,
          reservationId: params.reservationId,
        }
      : null;

  try {
    await prisma.$transaction(async (tx) => {
      await postLedgerEntryInTx(tx, payoutInput);
      if (feeInput) await postLedgerEntryInTx(tx, feeInput);
    }, ESCROW_TX_OPTIONS);
    return { payoutPosted: true, feePosted: feeInput !== null };
  } catch (err: unknown) {
    // Atomic PAYOUT+FEE failed — most likely a reservation overdraw from an
    // unexpected concurrent drain despite the leg-level pre-check. Money
    // already left the provider by this point; the ledger must never stay
    // silent about a real payout even when the (smaller) fee line can't
    // fit. Retry PAYOUT ALONE — reuses the same idempotencyKey, so if it
    // was already posted by an earlier partial attempt this is a safe
    // replay ack, not a double debit.
    try {
      await postLedgerEntry(payoutInput);
      await recordAlert({
        severity: "CRITICAL",
        source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
        code: ALERT_CODES.ESCROW_PAYOUT_HELD,
        message:
          `Escrow PAYOUT_FEE entry failed to post for payment ${params.paymentId} ` +
          `(cycle ${params.payCycleId}, rail ${params.rail}) after the money already left the ` +
          `provider — the PAYOUT entry posted alone. Reconcile the missing fee line by hand: ${
            err instanceof Error ? err.message : String(err)
          }`,
        entityType: "payment",
        entityId: params.paymentId,
        context: { payCycleId: params.payCycleId, rail: params.rail, feeCents: params.feeCents },
      });
      return { payoutPosted: true, feePosted: false };
    } catch (err2: unknown) {
      // Genuinely couldn't post even the PAYOUT alone — money left the
      // provider with NOTHING recoverable from the reservation. Round 2
      // (H4): this is exactly the "unrecoverable clawback" `lib/escrow/
      // debt.ts` exists for — record it as a brand debt (debits whatever IS
      // in availableCents to zero via an audited ADJUSTMENT, the uncovered
      // remainder becomes an EscrowBrandDebt receivable, and the account
      // FREEZES until resolved) instead of leaving a bare alert with no
      // compensating ledger action at all.
      try {
        await recordBrandDebt({
          escrowAccountId: params.escrowAccountId,
          totalOwedCents: params.amountCents + params.feeCents,
          idempotencyKey: `escrow-debt:${params.paymentId}`,
          refType: "PAYOUT_TRANSFER",
          refId: params.paymentId,
          reason: `Escrow disbursement (${params.rail}, cycle ${params.payCycleId}) — money left the provider but neither PAYOUT nor PAYOUT_FEE could be posted to the reservation: ${
            err2 instanceof Error ? err2.message : String(err2)
          }`,
          createdById: ESCROW_SYSTEM_ACTOR_ID,
        });
        await recordAlert({
          severity: "CRITICAL",
          source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
          code: ALERT_CODES.ESCROW_PAYOUT_HELD,
          message:
            `Escrow PAYOUT ledger entry failed to post for payment ${params.paymentId} ` +
            `(cycle ${params.payCycleId}, rail ${params.rail}) even after the money already left ` +
            `the provider — recorded as an EscrowBrandDebt and FROZE the account. Owner must review.`,
          entityType: "payment",
          entityId: params.paymentId,
          context: { payCycleId: params.payCycleId, rail: params.rail },
        });
      } catch (err3: unknown) {
        // Even the debt fallback failed (e.g. the account row itself is
        // gone) — this is the true last resort: alert loudly, never pretend
        // this is handled.
        await recordAlert({
          severity: "CRITICAL",
          source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
          code: ALERT_CODES.ESCROW_PAYOUT_HELD,
          message:
            `Escrow PAYOUT ledger entry AND the brand-debt fallback both failed to post for ` +
            `payment ${params.paymentId} (cycle ${params.payCycleId}, rail ${params.rail}) after ` +
            `the money already left the provider. MUST reconcile by hand: ${
              err3 instanceof Error ? err3.message : String(err3)
            }`,
          entityType: "payment",
          entityId: params.paymentId,
          context: { payCycleId: params.payCycleId, rail: params.rail },
        });
      }
      return { payoutPosted: false, feePosted: false };
    }
  }
}

/**
 * The refusal reason a re-send is failed with. Deliberately explicit: an
 * operator reading a FAILED payment must be able to tell this apart from a
 * provider rejection.
 */
const ALREADY_LEDGERED_REFUSAL =
  "A PAYOUT ledger entry already exists for this payment — refusing a second send the ledger could not record";

/**
 * REFUSE to dispatch a Payment that already has a PAYOUT ledger entry.
 *
 * `postPayoutLedgerEntries` keys the PAYOUT deterministically on the paymentId
 * (`escrow-payout:<paymentId>`). That key is exactly what makes a retry of the
 * LEDGER POST safe — and exactly what makes a retry of the SEND unsafe: a
 * second dispatch of the same Payment moves real provider money and then
 * dedupes into `duplicate: true`, inserting NOTHING. Net effect of
 * PAYOUT + PAYOUT_REVERSAL + a successful re-send is a ledger that says $0 was
 * spent while cash really did leave Ripple's balance, so the brand's escrow is
 * credited back money Ripple paid out. Silent, and in Ripple's disfavour.
 *
 * A Payment genuinely CAN come back around to a claimable status:
 * `postEscrowPayoutReversal` (lib/escrow/payout-reversal.ts) reopens a reversed
 * payout, and `app/api/brand/payments/[id]/route.ts` lets a brand move a FAILED
 * payment back to PENDING. Neither path knows anything about ledger keys, and
 * neither should have to — so the check belongs HERE, at the last point before
 * money moves, on every rail, however the row was reopened.
 *
 * Fails CLOSED and LOUD: FAILED plus a CRITICAL alert, rather than paying
 * twice quietly. Re-paying a creator whose payout was reversed stays an
 * operator decision until the ledger can represent a second attempt — see the
 * follow-up noted in the PR description (attempt-indexed payout keys, plus a
 * per-send identity on the reversal so redelivery cannot mis-target).
 */
async function payoutAlreadyLedgered(paymentId: string): Promise<boolean> {
  const existing = await prisma.escrowLedgerEntry.findUnique({
    where: { idempotencyKey: paymentPayoutKey(paymentId) },
    select: { id: true },
  });
  return existing !== null;
}

/** Claim: PENDING/APPROVED -> SENT, atomically, so two concurrent ticks can
 * never both dispatch the same Payment. Returns false if already claimed. */
async function claimPayment(paymentId: string, provider: string): Promise<boolean> {
  const claim = await prisma.payment.updateMany({
    where: { id: paymentId, status: { in: ["PENDING", "APPROVED"] } },
    data: { status: "SENT", provider, sentAt: new Date() },
  });
  return claim.count === 1;
}

/**
 * Revert a claim on a per-creator SEND failure. Money never left (no
 * PAYOUT was ever posted), so the reservation is left COMPLETELY UNTOUCHED
 * — still OPEN, still holding this creator's cents as reserved — so a
 * FUTURE retry (a later disbursement tick, once the underlying problem is
 * fixed) can still pay this exact creator out of the SAME reservation.
 *
 * Binding integration rule (U1 adversarial verification): a RELEASE is
 * TERMINAL — it moves cents back to `availableCents`, making them
 * spendable by ANY future cycle's reservation, not just a retry of this
 * one. Releasing per-creator on a merely-retryable failure would let this
 * cycle's money wander off to a different brand-cycle's reservation while
 * this creator is still owed it. `releaseEscrowReservation` must only ever
 * be called once every leg of a cycle has reached a TERMINAL outcome
 * (succeeded or given up for good) — this router does not yet implement
 * that end-of-cycle close-out step (see the PR description); it only ever
 * marks a failed send FAILED and leaves the reservation exactly as it was.
 */
async function revertClaim(params: {
  paymentId: string;
  failureReason: string;
}): Promise<void> {
  await prisma.payment.updateMany({
    where: { id: params.paymentId, status: "SENT" },
    data: { status: "FAILED", failureReason: params.failureReason },
  });
}

/**
 * H13 — pay exactly the destination that was true the FIRST time this
 * router committed to paying this creator; reject a changed destination.
 *
 * This router doesn't own close-time creation (U3 does), so it can't rely
 * on a close-time freeze existing yet. Instead it freezes ON FIRST DISPATCH
 * ATTEMPT (right after the atomic claim wins — see call sites): the first
 * time a Payment is claimed for a WISE/PAYPAL send, its current
 * `CreatorPayoutInfo`-derived destination is fingerprinted (reusing the
 * SAME keyed HMAC as lib/payout/recipient-fingerprint.ts) and persisted to
 * `Payment.recipientFingerprint`. Every SUBSEQUENT attempt (a retry after a
 * transient failure) recomputes the CURRENT fingerprint and must match — a
 * mismatch means the creator's Wise/PayPal email changed between the first
 * commit and this retry, which is rejected outright rather than silently
 * paying the new destination (protects against a compromised/attacker-
 * edited payout destination redirecting an already-committed payment).
 *
 * If `Payment.recipientFingerprint` was ALREADY populated by a future U3
 * close-time freeze, this still verifies against it — first-dispatch-freeze
 * is a strict SUPERSET of a close-time freeze, never a replacement that
 * loosens it.
 */
async function freezeOrVerifyRecipientFingerprint(params: {
  paymentId: string;
  method: "WISE" | "PAYPAL";
  wiseEmail?: string;
  paypalEmail?: string;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  let current: string;
  try {
    current = recipientFingerprint({
      method: params.method,
      wiseEmail: params.wiseEmail,
      paypalEmail: params.paypalEmail,
    });
  } catch (err: unknown) {
    // fingerprintKey() throws fail-closed on a missing/malformed
    // ENCRYPTION_KEY — never silently skip the drift check.
    return {
      ok: false,
      reason: err instanceof Error ? err.message : "Unable to fingerprint recipient",
    };
  }

  const existing = await prisma.payment.findUnique({
    where: { id: params.paymentId },
    select: { recipientFingerprint: true },
  });
  if (!existing) return { ok: false, reason: "Payment not found" };

  if (!existing.recipientFingerprint) {
    await prisma.payment.update({
      where: { id: params.paymentId },
      data: { recipientFingerprint: current },
    });
    return { ok: true };
  }

  if (existing.recipientFingerprint !== current) {
    return {
      ok: false,
      reason:
        "Payout destination changed since it was first committed for disbursement — refusing to send to the new destination",
    };
  }
  return { ok: true };
}

async function upsertPaymentTransaction(params: {
  paymentId: string;
  provider: string;
  providerPayoutId: string;
  providerStatus: string;
  responsePayload?: object;
}): Promise<void> {
  await prisma.paymentTransaction.upsert({
    where: { paymentId: params.paymentId },
    create: {
      paymentId: params.paymentId,
      provider: params.provider,
      providerPayoutId: params.providerPayoutId,
      providerStatus: params.providerStatus,
      responsePayload: params.responsePayload as never,
    },
    update: {
      providerPayoutId: params.providerPayoutId,
      providerStatus: params.providerStatus,
      responsePayload: params.responsePayload as never,
    },
  });
}

/**
 * Persists a Wise transferId on BOTH the Payment and its PaymentTransaction,
 * atomically — the escrow twin of the hook `lib/payout/wise-batch.ts` and the
 * manual Wise route already pass.
 *
 * Why both rows: the reconcilers and webhook backstops do not agree on where to
 * look. `lib/escrow/wise-reconcile.ts` joins through `transaction`, the
 * brand-scoped track backstop joins on `Payment.providerPayoutId`. Writing one
 * and not the other leaves a transfer visible to only half of them.
 *
 * Called from `onTransferCreated`, i.e. BEFORE funding. The ~40s create->fund
 * window used to be the escrow Wise leg's blind spot: this was the ONLY Wise
 * send in the repo that passed no hook, so a worker kill in that window left a
 * SENT row with NO provider id anywhere — real money in flight that no
 * reconciler could ever join back to. Transfer creation is idempotent on a
 * customerTransactionId derived deterministically from the paymentId, so
 * persisting early can never cause a double send.
 */
async function persistWiseTransferId(
  paymentId: string,
  transferId: number,
  environment: WiseProviderEnvironment,
): Promise<void> {
  const idStr = String(transferId);
  await prisma.$transaction(async (db) => {
    await db.payment.update({
      where: { id: paymentId },
      data: { providerPayoutId: idStr, providerEnvironment: environment },
    });
    await db.paymentTransaction.upsert({
      where: { paymentId },
      create: {
        paymentId,
        provider: "WISE",
        providerPayoutId: idStr,
        providerStatus: "CREATED",
        providerEnvironment: environment,
        currency: "USD",
        responsePayload: { transferId } as unknown as object,
      },
      update: {
        providerPayoutId: idStr,
        providerStatus: "CREATED",
        providerEnvironment: environment,
        currency: "USD",
      },
    });
  });
}

// ─── Leg dispatchers ─────────────────────────────────────────────────────

/** Result of the locked balance+headroom decision, common to every rail. */
type LegPreflightDecision =
  | { proceed: true; assumedAvailableCents: number }
  | { proceed: false; held: LegHoldInfo };

async function dispatchConnectLeg(
  payCycleId: string,
  escrowAccountId: string,
  reservationId: string,
  candidates: CandidatePayment[],
): Promise<LegDispatchResult> {
  const required = candidates.reduce((s, c) => s + c.amountCents, 0);
  const totalFeeCents = candidates.reduce((s, c) => s + payoutFeeCents(c.amountCents), 0);

  // H10: the balance + reservation-headroom DECISION is taken under a
  // per-rail advisory lock so two concurrent leg dispatches for CONNECT can
  // never both observe the same physical-balance snapshot and both decide
  // "sufficient" at the same instant. See lib/escrow/disburse-lock.ts for
  // the documented residual gap (the lock does not span the send loop).
  const decision: LegPreflightDecision = await withTreasuryCheckLock("CONNECT", async () => {
    const balance = await checkPlatformStripeBalance(required);
    if (!balance.ok) {
      const held = await alertLegHeld(payCycleId, "CONNECT", balance, required);
      return { proceed: false, held };
    }
    const remaining = await getReservationRemaining(reservationId);
    if (remaining < required + totalFeeCents) {
      const held: LegHoldInfo = {
        rail: "CONNECT",
        reason: "RESERVATION_HEADROOM",
        requiredCents: required + totalFeeCents,
        availableCents: remaining,
        shortfallCents: required + totalFeeCents - remaining,
      };
      await recordAlert({
        severity: "CRITICAL",
        source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
        code: ALERT_CODES.ESCROW_TREASURY_SHORT,
        message:
          `Escrow disbursement HELD for cycle ${payCycleId}, rail CONNECT: the reservation has ` +
          `only ${remaining}c remaining but this leg needs ${required + totalFeeCents}c (gross + fees). ` +
          `The reservation may be undersized (missing rail-fee headroom) — no creator was paid.`,
        entityType: "payCycle",
        entityId: payCycleId,
        context: { payCycleId, ...held },
      });
      return { proceed: false, held };
    }
    return { proceed: true, assumedAvailableCents: balance.availableCents };
  });

  if (!decision.proceed) {
    return {
      rail: "CONNECT",
      candidateCount: candidates.length,
      candidateCents: required,
      paidCount: 0,
      paidCents: 0,
      feeCents: 0,
      failedCount: 0,
      held: decision.held,
      killSwitchRefusedCount: 0,
    };
  }

  let paidCount = 0;
  let paidCents = 0;
  let feeCents = 0;
  let failedCount = 0;
  let killSwitchRefusedCount = 0;
  let killSwitchReason = "";
  // H10 (within-leg mitigation): decrement the locked snapshot as each send
  // succeeds so THIS leg run can never assume more of Ripple's balance than
  // it originally observed, even though the lock itself only covered the
  // initial decision (see disburse-lock.ts's documented residual gap).
  let assumedRemainingCents = decision.assumedAvailableCents;

  for (const c of candidates) {
    // ── EMERGENCY STOP ── read FRESH for EVERY candidate, before the claim.
    // Per-candidate (not per-leg) so a flip lands within ONE payment rather
    // than letting a 50-creator leg drain; before the claim so a refusal
    // leaves the row completely untouched (still PENDING, reservation still
    // OPEN) and it pays on the next tick with no operator cleanup.
    const stop = await checkEscrowKillSwitch({
      rail: "CONNECT",
      entityType: "payCycle",
      entityId: payCycleId,
      context: { payCycleId, paymentId: c.id },
    });
    if (stop) {
      killSwitchRefusedCount += 1;
      killSwitchReason = stop.reason;
      continue;
    }

    const projectedFee = payoutFeeCents(c.amountCents);
    if (assumedRemainingCents < c.amountCents + projectedFee) {
      failedCount += 1;
      await recordAlert({
        severity: "CRITICAL",
        source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
        code: ALERT_CODES.ESCROW_TREASURY_SHORT,
        message: `Escrow CONNECT disbursement for payment ${c.id} (cycle ${payCycleId}) HELD mid-leg: this leg's own running balance was exhausted by earlier sends in the same run. Not claimed; retryable.`,
        entityType: "payment",
        entityId: c.id,
        context: { payCycleId, assumedRemainingCents },
      });
      continue;
    }

    const claimed = await claimPayment(c.id, CONNECT_PAYMENT_PROVIDER);
    if (!claimed) continue; // already handled by a concurrent run

    if (await payoutAlreadyLedgered(c.id)) {
      failedCount += 1;
      await revertClaim({ paymentId: c.id, failureReason: ALREADY_LEDGERED_REFUSAL });
      await recordAlert({
        severity: "CRITICAL",
        source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
        code: ALERT_CODES.ESCROW_PAYOUT_HELD,
        message: `Escrow Connect payout for payment ${c.id} (cycle ${payCycleId}) REFUSED: ${ALREADY_LEDGERED_REFUSAL}. Left FAILED for an operator to reconcile — nobody was paid twice.`,
        entityType: "payment",
        entityId: c.id,
        context: { payCycleId },
      });
      continue;
    }

    const account = await prisma.connectedPayoutAccount.findUnique({
      where: { userId: c.creatorId },
      select: { stripeAccountId: true, status: true },
    });
    if (!account || account.status !== "READY") {
      failedCount += 1;
      await revertClaim({
        paymentId: c.id,
        failureReason: "Creator's Stripe Connect account is not READY",
      });
      continue;
    }

    try {
      const transfer = await createTransfer({
        amountCents: c.amountCents,
        destinationAccountId: account.stripeAccountId,
        idempotencyKey: transferIdempotencyKey(payCycleId, c.creatorId),
        transferGroup: `escrow_${payCycleId}`,
        metadata: { escrowPaymentId: c.id, payCycleId },
      });

      await upsertPaymentTransaction({
        paymentId: c.id,
        provider: CONNECT_PAYMENT_PROVIDER,
        providerPayoutId: transfer.id,
        providerStatus: "CREATED",
      });

      const fee = payoutFeeCents(c.amountCents);
      const posted = await postPayoutLedgerEntries({
        payCycleId,
        escrowAccountId,
        reservationId,
        paymentId: c.id,
        amountCents: c.amountCents,
        feeCents: fee,
        rail: "CONNECT",
      });
      paidCount += 1;
      paidCents += c.amountCents;
      if (posted.feePosted) feeCents += fee;
      assumedRemainingCents -= c.amountCents + projectedFee;
    } catch (err: unknown) {
      // Stripe transfer.create failure. `createTransfer` passes a
      // DETERMINISTIC idempotencyKey, so a retry can never double-transfer
      // — safe to revert the claim; the reservation stays OPEN/untouched
      // so a future tick can retry this exact creator.
      failedCount += 1;
      await revertClaim({
        paymentId: c.id,
        failureReason: err instanceof Error ? err.message : "Unknown Stripe transfer error",
      });
    }
  }

  return {
    rail: "CONNECT",
    candidateCount: candidates.length,
    candidateCents: required,
    paidCount,
    paidCents,
    feeCents,
    failedCount,
    held:
      killSwitchRefusedCount > 0
        ? await alertLegKillSwitched(
            payCycleId,
            "CONNECT",
            required,
            killSwitchRefusedCount,
            killSwitchReason,
          )
        : null,
    killSwitchRefusedCount,
  };
}

async function dispatchWiseLeg(
  payCycleId: string,
  escrowAccountId: string,
  reservationId: string,
  candidates: WiseCandidate[],
): Promise<LegDispatchResult> {
  const required = candidates.reduce((s, c) => s + c.amountCents, 0);

  // H10: see dispatchConnectLeg's comment — same locked decision pattern.
  const decision: LegPreflightDecision = await withTreasuryCheckLock("WISE", async () => {
    const balance = await checkPlatformWiseBalance(required);
    if (!balance.ok) {
      const held = await alertLegHeld(payCycleId, "WISE", balance, required);
      return { proceed: false, held };
    }
    const remaining = await getReservationRemaining(reservationId);
    if (remaining < required) {
      const held: LegHoldInfo = {
        rail: "WISE",
        reason: "RESERVATION_HEADROOM",
        requiredCents: required,
        availableCents: remaining,
        shortfallCents: required - remaining,
      };
      await recordAlert({
        severity: "CRITICAL",
        source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
        code: ALERT_CODES.ESCROW_TREASURY_SHORT,
        message: `Escrow disbursement HELD for cycle ${payCycleId}, rail WISE: reservation has only ${remaining}c remaining, leg needs ${required}c. No creator was paid.`,
        entityType: "payCycle",
        entityId: payCycleId,
        context: { payCycleId, ...held },
      });
      return { proceed: false, held };
    }
    return { proceed: true, assumedAvailableCents: balance.availableCents };
  });

  if (!decision.proceed) {
    return {
      rail: "WISE",
      candidateCount: candidates.length,
      candidateCents: required,
      paidCount: 0,
      paidCents: 0,
      feeCents: 0,
      failedCount: 0,
      held: decision.held,
      killSwitchRefusedCount: 0,
    };
  }

  const platformCreds = getPlatformWiseCredentials();
  // Balance check already returned ok=true, which requires configured
  // credentials — this is a defense-in-depth guard, not a reachable branch.
  if (!platformCreds.configured) {
    const held: LegHoldInfo = {
      rail: "WISE",
      reason: "NOT_CONFIGURED",
      requiredCents: required,
      availableCents: null,
      shortfallCents: null,
    };
    return {
      rail: "WISE",
      candidateCount: candidates.length,
      candidateCents: required,
      paidCount: 0,
      paidCents: 0,
      feeCents: 0,
      failedCount: 0,
      held,
      killSwitchRefusedCount: 0,
    };
  }
  const creds: WiseCredentials = {
    token: platformCreds.value.apiToken,
    profileId: platformCreds.value.profileId,
    live: true,
  };

  let paidCount = 0;
  let paidCents = 0;
  let failedCount = 0;
  let killSwitchRefusedCount = 0;
  let killSwitchReason = "";
  // H10 (within-leg mitigation) — see dispatchConnectLeg's comment.
  let assumedRemainingCents = decision.assumedAvailableCents;

  for (const c of candidates) {
    // ── EMERGENCY STOP ── see dispatchConnectLeg's comment: FRESH read per
    // candidate, before the claim, so a refusal is clean and resumable.
    const stop = await checkEscrowKillSwitch({
      rail: "WISE",
      entityType: "payCycle",
      entityId: payCycleId,
      context: { payCycleId, paymentId: c.id },
    });
    if (stop) {
      killSwitchRefusedCount += 1;
      killSwitchReason = stop.reason;
      continue;
    }

    if (!c.wiseEmail) {
      failedCount += 1;
      continue;
    }
    if (assumedRemainingCents < c.amountCents) {
      failedCount += 1;
      await recordAlert({
        severity: "CRITICAL",
        source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
        code: ALERT_CODES.ESCROW_TREASURY_SHORT,
        message: `Escrow WISE disbursement for payment ${c.id} (cycle ${payCycleId}) HELD mid-leg: this leg's own running balance was exhausted by earlier sends in the same run. Not claimed; retryable.`,
        entityType: "payment",
        entityId: c.id,
        context: { payCycleId, assumedRemainingCents },
      });
      continue;
    }
    const claimed = await claimPayment(c.id, "WISE");
    if (!claimed) continue;

    if (await payoutAlreadyLedgered(c.id)) {
      failedCount += 1;
      await revertClaim({ paymentId: c.id, failureReason: ALREADY_LEDGERED_REFUSAL });
      await recordAlert({
        severity: "CRITICAL",
        source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
        code: ALERT_CODES.ESCROW_PAYOUT_HELD,
        message: `Escrow Wise payout for payment ${c.id} (cycle ${payCycleId}) REFUSED: ${ALREADY_LEDGERED_REFUSAL}. Left FAILED for an operator to reconcile — nobody was paid twice.`,
        entityType: "payment",
        entityId: c.id,
        context: { payCycleId },
      });
      continue;
    }

    // H13: pay exactly the destination frozen on first dispatch; reject a
    // changed destination rather than silently sending to the new one.
    const fingerprintCheck = await freezeOrVerifyRecipientFingerprint({
      paymentId: c.id,
      method: "WISE",
      wiseEmail: c.wiseEmail,
    });
    if (!fingerprintCheck.ok) {
      failedCount += 1;
      await revertClaim({ paymentId: c.id, failureReason: fingerprintCheck.reason });
      await recordAlert({
        severity: "CRITICAL",
        source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
        code: ALERT_CODES.ESCROW_PAYOUT_HELD,
        message: `Escrow Wise payout for payment ${c.id} (cycle ${payCycleId}) REFUSED: ${fingerprintCheck.reason}`,
        entityType: "payment",
        entityId: c.id,
        context: { payCycleId },
      });
      continue;
    }

    const result = await sendWisePayoutWithCredentials(
      creds,
      {
        paymentId: c.id,
        recipientEmail: c.wiseEmail,
        recipientName: c.recipientName,
        amount: c.amountCents / 100,
        currency: "USD",
        // The Wise uncap, reaching the ESCROW rail. `currency` (what Ripple
        // DEBITS from its own USD balance) stays USD forever and the ledger /
        // reservation math is untouched; this is only what the creator
        // RECEIVES. `undefined` for a creator who chose nothing, which is
        // byte-identical to the pre-uncap escrow send.
        targetCurrency: c.targetCurrency,
      },
      {
        // Persist the transferId the INSTANT Wise creates it, BEFORE funding.
        // Every other Wise call site in the repo passes this; this one did not,
        // which is what made an escrow Wise send the only one that could strand
        // real money with no provider id to reconcile against. A THROW here
        // makes the client skip funding and return the transferId on the
        // failure — the AMBIGUOUS branch below persists it as a second chance.
        onTransferCreated: async (transferId, environment) => {
          await persistWiseTransferId(c.id, transferId, environment);
        },
      },
    );

    if (result.ok) {
      await upsertPaymentTransaction({
        paymentId: c.id,
        provider: "WISE",
        providerPayoutId: String(result.transferId),
        providerStatus: "CREATED",
      });
      await postPayoutLedgerEntries({
        payCycleId,
        escrowAccountId,
        reservationId,
        paymentId: c.id,
        amountCents: c.amountCents,
        feeCents: 0,
        rail: "WISE",
      });
      paidCount += 1;
      paidCents += c.amountCents;
      assumedRemainingCents -= c.amountCents;
      continue;
    }

    // AMBIGUOUS (or a create-failure that still returns a transferId): the
    // outcome is genuinely unknown or a transfer WAS created — leave the
    // row SENT for reconciliation, mirroring the brand-scoped batch's own
    // handling. Only a definitive REJECTED (or a pre-transfer failure with
    // no transferId at all) is "money never left".
    failedCount += 1;
    if (result.fundingOutcome === "AMBIGUOUS" || result.transferId != null) {
      // SECOND chance to make the row reconcilable. The pre-fund hook above is
      // the primary persist, but it can itself throw (that is exactly why the
      // client hands the transferId back on the failure result), and a
      // `haltedBeforeFund` result arrives the same way. Without this, the id
      // Wise just handed us was dropped into an alert context and the row went
      // to the reconciler with nothing to poll.
      let persistError: string | null = null;
      if (result.transferId != null) {
        try {
          await persistWiseTransferId(
            c.id,
            result.transferId,
            result.providerEnvironment ?? "SANDBOX",
          );
        } catch (err: unknown) {
          persistError = err instanceof Error ? err.message : "unknown persist error";
        }
      }
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
        code: ALERT_CODES.ESCROW_PAYOUT_HELD,
        message:
          `Escrow Wise payout for payment ${c.id} (cycle ${payCycleId}) has an INDETERMINATE outcome (${result.error ?? "unknown"}). Left SENT for reconciliation — no ledger entry posted yet.` +
          (result.transferId == null
            ? " NO Wise transferId was returned, so this row cannot be polled by id — see wise-reconcile.ts's stranded-row handling."
            : persistError !== null
              ? ` The transferId ${result.transferId} could NOT be persisted (${persistError}) — reconcile by hand.`
              : ` Wise transferId ${result.transferId} persisted for the reconciler.`),
        entityType: "payment",
        entityId: c.id,
        context: {
          payCycleId,
          transferId: result.transferId ?? null,
          transferIdPersisted: result.transferId != null && persistError === null,
        },
      });
      continue;
    }
    // Definitive REJECTED (or a pre-transfer failure with no transferId):
    // money never left. Revert the claim; the reservation stays
    // OPEN/untouched so a future tick can retry this exact creator.
    await revertClaim({
      paymentId: c.id,
      failureReason: result.error ?? "Unknown Wise error",
    });
  }

  return {
    rail: "WISE",
    candidateCount: candidates.length,
    candidateCents: required,
    paidCount,
    paidCents,
    feeCents: 0,
    failedCount,
    held:
      killSwitchRefusedCount > 0
        ? await alertLegKillSwitched(
            payCycleId,
            "WISE",
            required,
            killSwitchRefusedCount,
            killSwitchReason,
          )
        : null,
    killSwitchRefusedCount,
  };
}

/** A launch-gate refusal: either a policy decision, or an unevaluable gate. */
type LaunchGateBlock = {
  gateReason?: Exclude<PayoutGateReason, "ALLOWED">;
  gateError?: string;
};

/**
 * Resolves the payout launch gate for `rail` at the POINT OF DISPATCH.
 *
 * Why here and not only at the route edge: `assertPayoutLaunchAllowed` was
 * called ONLY from the Wise/config routes, so this router — reached every 4
 * minutes by worker/escrow-disburse.ts over OPEN reservations — never consulted
 * it, and neither did the manual Pay-Now route. A gate that only runs at the
 * route edge is a landmine whichever way it votes: the worker is the path that
 * actually moves most of the money, so an operator narrowing the allowlist
 * (the canary/kill control) would not have stopped it. Enforcing at dispatch
 * makes the gate hold regardless of entry point.
 *
 * Returns `null` when the rail is allowed, else the reason it is blocked.
 *
 * FAIL-CLOSED: any unexpected error from the gate (it reads SiteSettings) is
 * treated as a BLOCK, not a pass — a gate we cannot evaluate must never
 * authorize money movement — but it is reported as `gateError`, never dressed
 * up as a policy `gateReason` the gate did not actually return.
 */
async function resolveLaunchGateBlock(
  brandId: string,
  rail: "PAYPAL" | "WISE" | "CONNECT",
): Promise<LaunchGateBlock | null> {
  try {
    await assertPayoutLaunchAllowed(brandId, rail);
    return null;
  } catch (err: unknown) {
    if (err instanceof PayoutLaunchBlockedError) return { gateReason: err.reason };
    return {
      gateError: err instanceof Error ? err.message : "unknown launch-gate error",
    };
  }
}

async function dispatchPayPalLeg(
  payCycleId: string,
  brandId: string,
  escrowAccountId: string,
  reservationId: string,
  candidates: Array<CandidatePayment & { paypalEmail?: string }>,
): Promise<LegDispatchResult> {
  const required = candidates.reduce((s, c) => s + c.amountCents, 0);

  // ── Launch gate, BEFORE any credential read, balance probe or provider call ──
  // A blocked rail is a clean SKIP, never a throw: the tick processes 50
  // reservations per pass and a throw here would abort this cycle (and, before
  // the per-cycle try/catch in worker/escrow-disburse.ts, the whole batch).
  // A held leg touches NOTHING — no claim, no ledger entry, no reservation
  // write — so the reservation stays OPEN with this creator's cents still
  // reserved, and a later tick pays them the moment the gate opens.
  const gateBlock = await resolveLaunchGateBlock(brandId, "PAYPAL");
  if (gateBlock) {
    const held: LegHoldInfo = {
      rail: "PAYPAL",
      reason: "LAUNCH_BLOCKED",
      requiredCents: required,
      availableCents: null,
      shortfallCents: null,
      ...(gateBlock.gateReason ? { gateReason: gateBlock.gateReason } : {}),
      ...(gateBlock.gateError ? { gateError: gateBlock.gateError } : {}),
    };
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
      code: ALERT_CODES.ESCROW_PAYOUT_HELD,
      message:
        `Escrow disbursement SKIPPED for cycle ${payCycleId}, rail PAYPAL: the payout ` +
        `launch gate did not allow this rail (${
          gateBlock.gateReason ?? `gate unevaluable: ${gateBlock.gateError}`
        }). No PayPal call was attempted and no creator was paid; the reservation stays ` +
        `OPEN and retries once the gate allows it.`,
      entityType: "payCycle",
      entityId: payCycleId,
      context: { payCycleId, brandId, candidateCount: candidates.length, ...held },
    });
    return {
      rail: "PAYPAL",
      candidateCount: candidates.length,
      candidateCents: required,
      paidCount: 0,
      paidCents: 0,
      feeCents: 0,
      failedCount: 0,
      held,
      killSwitchRefusedCount: 0,
    };
  }

  // H10: same locked decision pattern as Connect/Wise — wraps the coherence
  // check + balance check + headroom check.
  const decision: LegPreflightDecision = await withTreasuryCheckLock("PAYPAL", async () => {
    // H11/M16: refuse to dispatch on an incoherent live/sandbox config
    // BEFORE even reading a (possibly wrong-mode) balance.
    const coherence = checkPlatformCredentialModeCoherence();
    if (!coherence.coherent) {
      const held: LegHoldInfo = {
        rail: "PAYPAL",
        reason: "NOT_CONFIGURED",
        requiredCents: required,
        availableCents: null,
        shortfallCents: null,
      };
      await recordAlert({
        severity: "CRITICAL",
        source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
        code: ALERT_CODES.ESCROW_PAYOUT_HELD,
        message:
          `Escrow disbursement HELD for cycle ${payCycleId}, rail PAYPAL: live/sandbox mode ` +
          `MISMATCH — app PAYMENT_MODE is "${coherence.appMode}" but PLATFORM_PAYPAL_MODE ` +
          `resolves "${coherence.platformMode}". Fix the env config; no creator was paid.`,
        entityType: "payCycle",
        entityId: payCycleId,
        context: { payCycleId, ...coherence },
      });
      return { proceed: false, held };
    }

    const balance = await checkPlatformPayPalBalance(required);
    if (!balance.ok) {
      const held = await alertLegHeld(payCycleId, "PAYPAL", balance, required);
      return { proceed: false, held };
    }

    // Reachable now. This used to be dead code because
    // `checkPlatformPayPalBalance` was a stub that could never return ok:true;
    // it performs a real balance read as of this change, so the reservation
    // headroom check below is a live guard on the PayPal rail, exactly as it
    // already was on Connect and Wise.
    const remaining = await getReservationRemaining(reservationId);
    if (remaining < required) {
      const held: LegHoldInfo = {
        rail: "PAYPAL",
        reason: "RESERVATION_HEADROOM",
        requiredCents: required,
        availableCents: remaining,
        shortfallCents: required - remaining,
      };
      await recordAlert({
        severity: "CRITICAL",
        source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
        code: ALERT_CODES.ESCROW_TREASURY_SHORT,
        message: `Escrow disbursement HELD for cycle ${payCycleId}, rail PAYPAL: reservation has only ${remaining}c remaining, leg needs ${required}c. No creator was paid.`,
        entityType: "payCycle",
        entityId: payCycleId,
        context: { payCycleId, ...held },
      });
      return { proceed: false, held };
    }
    return { proceed: true, assumedAvailableCents: balance.availableCents };
  });

  if (!decision.proceed) {
    return {
      rail: "PAYPAL",
      candidateCount: candidates.length,
      candidateCents: required,
      paidCount: 0,
      paidCents: 0,
      feeCents: 0,
      failedCount: 0,
      held: decision.held,
      killSwitchRefusedCount: 0,
    };
  }

  const platformCreds = getPlatformPayPalCredentials();
  if (!platformCreds.configured) {
    const held: LegHoldInfo = {
      rail: "PAYPAL",
      reason: "NOT_CONFIGURED",
      requiredCents: required,
      availableCents: null,
      shortfallCents: null,
    };
    return {
      rail: "PAYPAL",
      candidateCount: candidates.length,
      candidateCents: required,
      paidCount: 0,
      paidCents: 0,
      feeCents: 0,
      failedCount: 0,
      held,
      killSwitchRefusedCount: 0,
    };
  }
  const creds: PayPalCredentials = {
    clientId: platformCreds.value.clientId,
    clientSecret: platformCreds.value.clientSecret,
    live: platformCreds.value.mode === "live",
  };

  let paidCount = 0;
  let paidCents = 0;
  let failedCount = 0;
  let killSwitchRefusedCount = 0;
  let killSwitchReason = "";
  // H10 (within-leg mitigation) — see dispatchConnectLeg's comment.
  let assumedRemainingCents = decision.assumedAvailableCents;

  for (const c of candidates) {
    // ── EMERGENCY STOP ── see dispatchConnectLeg's comment: FRESH read per
    // candidate, before the claim, so a refusal is clean and resumable.
    const stop = await checkEscrowKillSwitch({
      rail: "PAYPAL",
      entityType: "payCycle",
      entityId: payCycleId,
      context: { payCycleId, paymentId: c.id },
    });
    if (stop) {
      killSwitchRefusedCount += 1;
      killSwitchReason = stop.reason;
      continue;
    }

    if (!c.paypalEmail) {
      failedCount += 1;
      continue;
    }
    if (assumedRemainingCents < c.amountCents) {
      failedCount += 1;
      await recordAlert({
        severity: "CRITICAL",
        source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
        code: ALERT_CODES.ESCROW_TREASURY_SHORT,
        message: `Escrow PAYPAL disbursement for payment ${c.id} (cycle ${payCycleId}) HELD mid-leg: this leg's own running balance was exhausted by earlier sends in the same run. Not claimed; retryable.`,
        entityType: "payment",
        entityId: c.id,
        context: { payCycleId, assumedRemainingCents },
      });
      continue;
    }
    const claimed = await claimPayment(c.id, "PAYPAL");
    if (!claimed) continue;

    if (await payoutAlreadyLedgered(c.id)) {
      failedCount += 1;
      await revertClaim({ paymentId: c.id, failureReason: ALREADY_LEDGERED_REFUSAL });
      await recordAlert({
        severity: "CRITICAL",
        source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
        code: ALERT_CODES.ESCROW_PAYOUT_HELD,
        message: `Escrow PayPal payout for payment ${c.id} (cycle ${payCycleId}) REFUSED: ${ALREADY_LEDGERED_REFUSAL}. Left FAILED for an operator to reconcile — nobody was paid twice.`,
        entityType: "payment",
        entityId: c.id,
        context: { payCycleId },
      });
      continue;
    }

    // H13: pay exactly the destination frozen on first dispatch; reject a
    // changed destination rather than silently sending to the new one.
    const fingerprintCheck = await freezeOrVerifyRecipientFingerprint({
      paymentId: c.id,
      method: "PAYPAL",
      paypalEmail: c.paypalEmail,
    });
    if (!fingerprintCheck.ok) {
      failedCount += 1;
      await revertClaim({ paymentId: c.id, failureReason: fingerprintCheck.reason });
      await recordAlert({
        severity: "CRITICAL",
        source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
        code: ALERT_CODES.ESCROW_PAYOUT_HELD,
        message: `Escrow PayPal payout for payment ${c.id} (cycle ${payCycleId}) REFUSED: ${fingerprintCheck.reason}`,
        entityType: "payment",
        entityId: c.id,
        context: { payCycleId },
      });
      continue;
    }

    const result = await sendPayPalPayoutWithCredentials(creds, {
      paymentId: c.id,
      recipientEmail: c.paypalEmail,
      amount: c.amountCents / 100,
      currency: "USD",
    });

    if (result.ok) {
      await upsertPaymentTransaction({
        paymentId: c.id,
        provider: "PAYPAL",
        providerPayoutId: result.payoutBatchId!,
        providerStatus: "CREATED",
        responsePayload: result.responsePayload,
      });
      await postPayoutLedgerEntries({
        payCycleId,
        escrowAccountId,
        reservationId,
        paymentId: c.id,
        amountCents: c.amountCents,
        feeCents: 0,
        rail: "PAYPAL",
      });
      paidCount += 1;
      paidCents += c.amountCents;
      assumedRemainingCents -= c.amountCents;
      continue;
    }

    failedCount += 1;

    // INDETERMINATE / DUPLICATE — the money's fate is unknown, or PayPal has
    // told us the batch already exists (which proves an earlier attempt WAS
    // accepted). Either way this row must NOT be walked back.
    //
    // This branch used to not exist. The comment that stood here claimed
    // "PayPal's payout create call is synchronous with no ambiguous state
    // exposed by this wrapper — any !ok means the batch was never accepted, so
    // money never left", and reverted unconditionally. That premise is FALSE: a
    // POST that times out may have been fully accepted. The resulting failure
    // mode was a genuine re-credit — batch accepted, our read timed out, the
    // retry timed out too, the row went FAILED, and because no PAYOUT ledger
    // entry is ever posted on the failure path the reservation kept counting
    // those cents as available/reservable. Money had left PayPal and the ledger
    // said it hadn't.
    //
    // So: leave the row SENT (as the claim set it), stamp the PaymentTransaction
    // FUNDING_INDETERMINATE so lib/payout-status.ts renders PROCESSING and keeps
    // the amount in totalOwed (never a green "Paid", never a false "Failed"),
    // post NO ledger entry, and touch the reservation NOT AT ALL — no release,
    // no consume. Exactly the posture the Wise AMBIGUOUS branch above takes.
    // Alert for manual reconciliation; we never retry the send ourselves.
    if (isUnresolvedPayPalSend(result.sendOutcome)) {
      const duplicate = result.sendOutcome === "DUPLICATE";
      await upsertPaymentTransaction({
        paymentId: c.id,
        provider: "PAYPAL",
        // No batch id exists to record: an indeterminate POST never yielded one,
        // and PayPal's duplicate rejection does not echo the original batch's id.
        // The row is joined back by sender_batch_id `ripple-{paymentId}` instead.
        providerPayoutId: "",
        providerStatus: FUNDING_INDETERMINATE,
        responsePayload: result.responsePayload ?? {
          error: result.error ?? "Unknown PayPal error",
        },
      });
      await recordAlert({
        severity: "CRITICAL",
        source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
        code: ALERT_CODES.PAYPAL_SEND_INDETERMINATE,
        message: duplicate
          ? `Escrow PayPal payout for payment ${c.id} (cycle ${payCycleId}) was refused by PayPal as a DUPLICATE batch, which proves an EARLIER attempt was accepted and the money left. Row left SENT and marked FUNDING_INDETERMINATE — never FAILED, and the escrow reservation was NOT reopened. MANUAL RECONCILIATION REQUIRED: look up sender_batch_id "ripple-${c.id}" in PayPal, confirm the payout, then settle this row and its ledger entry by hand.`
          : `Escrow PayPal payout for payment ${c.id} (cycle ${payCycleId}) has an INDETERMINATE outcome (${result.error ?? "unknown"}) — PayPal may have accepted the batch and moved the money. Row left SENT and marked FUNDING_INDETERMINATE (never guessed FAILED, never guessed PAID); NO ledger entry posted and the escrow reservation is untouched, so these cents cannot be re-spent. MANUAL RECONCILIATION REQUIRED: look up sender_batch_id "ripple-${c.id}" in PayPal. Do NOT blind-retry — if the batch exists the retry will be refused as a duplicate.`,
        entityType: "payment",
        entityId: c.id,
        context: {
          payCycleId,
          senderBatchId: `ripple-${c.id}`,
          sendOutcome: result.sendOutcome ?? null,
          amountCents: c.amountCents,
        },
      });
      continue;
    }

    // Definitively REJECTED: PayPal answered with a business rejection, or we
    // never issued the payout POST at all — the batch was NOT accepted, so money
    // never left. Revert the claim; the reservation stays OPEN/untouched so a
    // future tick can retry this exact creator. (Unchanged behaviour.)
    await revertClaim({
      paymentId: c.id,
      failureReason: result.error ?? "Unknown PayPal error",
    });
  }

  return {
    rail: "PAYPAL",
    candidateCount: candidates.length,
    candidateCents: required,
    paidCount,
    paidCents,
    feeCents: 0,
    failedCount,
    held:
      killSwitchRefusedCount > 0
        ? await alertLegKillSwitched(
            payCycleId,
            "PAYPAL",
            required,
            killSwitchRefusedCount,
            killSwitchReason,
          )
        : null,
    killSwitchRefusedCount,
  };
}

// ─── H13 (round 2) — cycle-level destination-digest verification ─────────

/**
 * Resolves which of `creatorIds` are Connect-lane for the digest recompute
 * — SAME priority rule as `partitionByRail` (CreatorPayoutInfo WISE/PAYPAL
 * with a valid email wins; else a READY ConnectedPayoutAccount is
 * Connect-lane) — independent of current Payment status, since the digest
 * must cover EVERY payable creator from close (including already-paid
 * ones), not just the currently-unpaid candidates `partitionByRail` sees.
 */
async function resolveConnectLaneCreatorIds(
  creatorIds: readonly string[],
  brandId: string,
): Promise<Set<string>> {
  if (creatorIds.length === 0) return new Set();
  const ids = [...creatorIds];
  const [payoutInfos, connectedAccounts] = await Promise.all([
    prisma.creatorPayoutInfo.findMany({ where: { brandId, creatorId: { in: ids } } }),
    prisma.connectedPayoutAccount.findMany({ where: { userId: { in: ids }, status: "READY" } }),
  ]);
  const infoByCreator = new Map(payoutInfos.map((i) => [i.creatorId, i]));
  const readyConnect = new Set(connectedAccounts.map((a) => a.userId));
  const connectLane = new Set<string>();
  for (const creatorId of ids) {
    const info = infoByCreator.get(creatorId);
    if (info?.method === "WISE" && parseWiseEmail(info.details)) continue;
    if (info?.method === "PAYPAL" && parsePaypalEmail(info.details)) continue;
    if (readyConnect.has(creatorId)) connectLane.add(creatorId);
  }
  return connectLane;
}

/**
 * H13 (round 2) — U3's canonical destination-freeze mechanism (spec §5,
 * "pay exactly the destination frozen at close"): recompute the SAME
 * digest U3 computed at close time (`PayCycle.escrowDestinationDigest`,
 * lib/escrow/cycle-close.ts `computePayoutDestinationDigest` — reused
 * VERBATIM, never reimplemented) from the CURRENT DB state and compare. A
 * mismatch means at least one payable creator's destination (or rail)
 * changed since close, and this router cannot isolate WHICH creator from a
 * single combined hash — the safe, conservative response is to HOLD THE
 * WHOLE CYCLE rather than risk paying a drifted destination nobody
 * verified at close. Run FRESH on every `disburseEscrowCycle` call (never
 * cached), so it re-verifies on every tick, not just the first attempt.
 *
 * This is IN ADDITION TO (not a replacement for) `freezeOrVerifyRecipient
 * Fingerprint` below, which independently protects the NARROWER
 * first-attempt-to-retry window at PER-CREATOR granularity — the two
 * layers compose: this one catches "close -> any tick" drift for
 * everyone; that one catches "first dispatch attempt -> a later retry"
 * drift for one specific creator even after this check has passed.
 */
async function verifyDestinationDigest(
  payCycleId: string,
  brandId: string,
  storedDigest: string | null,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!storedDigest) {
    // Never guess: a missing digest on an escrow cycle (should always be
    // set by U3's close — see cycle-close.ts) is treated as unverifiable,
    // not as "nothing to check".
    return { ok: false, reason: "no escrowDestinationDigest on file for this cycle" };
  }

  const entries = await prisma.payCycleEntry.findMany({
    where: { payCycleId },
    select: { creatorId: true, totalPay: true },
  });
  const payableCreatorIds = entries
    .filter((e) => e.creatorId !== null && e.creatorId !== brandId && toNum(e.totalPay) > 0)
    .map((e) => e.creatorId as string);

  const connectLaneCreatorIds = await resolveConnectLaneCreatorIds(payableCreatorIds, brandId);
  const recomputed = await computePayoutDestinationDigest(prisma, {
    brandId,
    creatorIds: payableCreatorIds,
    connectLaneCreatorIds,
  });

  if (recomputed !== storedDigest) {
    return {
      ok: false,
      reason: "at least one payable creator's payout destination (or rail) drifted since cycle close",
    };
  }
  return { ok: true };
}

// ─── Entry point ─────────────────────────────────────────────────────────

/**
 * Runs disbursement for one closed pay cycle. Safe to call repeatedly
 * (idempotent) — a no-op when there's nothing left to do, and every
 * already-paid/already-held creator is skipped via its Payment.status /
 * the atomic claim.
 */
export async function disburseEscrowCycle(
  payCycleId: string,
): Promise<DisburseEscrowCycleResult> {
  const reservation = await prisma.escrowReservation.findUnique({
    where: { payCycleId },
    include: {
      account: { select: { providerEnvironment: true } },
      payCycle: { select: { escrowDestinationDigest: true } },
    },
  });
  if (!reservation) {
    return { payCycleId, reservationId: null, skipped: true, skipReason: "NO_RESERVATION", legs: [], unresolvedCount: 0 };
  }
  if (reservation.status !== "OPEN") {
    return {
      payCycleId,
      reservationId: reservation.id,
      skipped: true,
      skipReason: "RESERVATION_NOT_OPEN",
      legs: [],
      unresolvedCount: 0,
    };
  }

  // H11 (round 2): refuse the WHOLE cycle if this brand's EscrowAccount was
  // stamped LIVE/SANDBOX inconsistent with how the app is currently running
  // — see lib/escrow/treasury.ts checkEscrowAccountEnvironmentCoherence.
  const envCoherence = checkEscrowAccountEnvironmentCoherence(reservation.account.providerEnvironment);
  if (!envCoherence.coherent) {
    await recordAlert({
      severity: "CRITICAL",
      source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
      code: ALERT_CODES.ESCROW_PAYOUT_HELD,
      message:
        `Escrow disbursement REFUSED for cycle ${payCycleId}: this brand's EscrowAccount is ` +
        `stamped ${envCoherence.accountEnvironment} but the app is running ${envCoherence.appMode}. ` +
        `No creator was paid — fix the account/app environment mismatch.`,
      entityType: "payCycle",
      entityId: payCycleId,
      context: { payCycleId, reservationId: reservation.id, ...envCoherence },
    });
    return {
      payCycleId,
      reservationId: reservation.id,
      skipped: true,
      skipReason: "ACCOUNT_ENVIRONMENT_MISMATCH",
      legs: [],
      unresolvedCount: 0,
    };
  }

  // H13 (round 2): recompute + verify U3's close-time destination digest
  // BEFORE any leg is even partitioned — see verifyDestinationDigest.
  const digestCheck = await verifyDestinationDigest(
    payCycleId,
    reservation.brandId,
    reservation.payCycle.escrowDestinationDigest,
  );
  if (!digestCheck.ok) {
    await recordAlert({
      severity: "CRITICAL",
      source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
      code: ALERT_CODES.ESCROW_PAYOUT_HELD,
      message: `Escrow disbursement REFUSED for cycle ${payCycleId}: ${digestCheck.reason}. No creator was paid.`,
      entityType: "payCycle",
      entityId: payCycleId,
      context: { payCycleId, reservationId: reservation.id },
    });
    return {
      payCycleId,
      reservationId: reservation.id,
      skipped: true,
      skipReason: "DESTINATION_DRIFT",
      legs: [],
      unresolvedCount: 0,
    };
  }

  const payments = await prisma.payment.findMany({
    where: { payCycleId, status: { in: ["PENDING", "APPROVED"] } },
    include: { creator: { select: { id: true, name: true, email: true } } },
  });

  const { connect, wise, paypal, unresolvedCount } = await partitionByRail(
    payments,
    reservation.brandId,
  );

  if (connect.length === 0 && wise.length === 0 && paypal.length === 0) {
    return {
      payCycleId,
      reservationId: reservation.id,
      skipped: true,
      skipReason: "NO_CANDIDATES",
      legs: [],
      unresolvedCount,
    };
  }

  const legs: LegDispatchResult[] = [];
  if (connect.length > 0) {
    legs.push(
      await dispatchConnectLeg(payCycleId, reservation.escrowAccountId, reservation.id, connect),
    );
  }
  if (wise.length > 0) {
    legs.push(
      await dispatchWiseLeg(
        payCycleId,
        reservation.escrowAccountId,
        reservation.id,
        wise,
      ),
    );
  }
  if (paypal.length > 0) {
    legs.push(
      await dispatchPayPalLeg(
        payCycleId,
        reservation.brandId,
        reservation.escrowAccountId,
        reservation.id,
        paypal as Array<CandidatePayment & { paypalEmail?: string }>,
      ),
    );
  }

  return { payCycleId, reservationId: reservation.id, skipped: false, legs, unresolvedCount };
}
