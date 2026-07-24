/**
 * Escrow epic (U2) — deposit lifecycle.
 *
 * Brand-initiated top-ups into their EscrowAccount: Stripe CARD (instant
 * settle) and ACH us_bank_account debit (pending until settlement, per spec
 * D7). Mirrors `PayCycleFunding` / `runStripeConnectFundJob`'s shape
 * (`lib/stripe/connect-payouts-worker.ts`) — same PaymentIntent +
 * idempotency-key + monotonic-status-CAS pattern — but persistent and
 * brand-scoped rather than tied to one pay cycle (spec §2.5).
 *
 * ─── State machine (spec §3.1 + coordinator campaign blocker C1) ───────────
 *   CARD:     CREATED -> PROCESSING -> SUCCEEDED (or FAILED)
 *   ACH_DEBIT: CREATED -> PROCESSING -> PENDING_SETTLEMENT -> SETTLED_HELD
 *              -> SUCCEEDED (or -> FAILED before settlement; or
 *              SETTLED_HELD/SUCCEEDED -> REVERSED on a post-settlement bank
 *              return / R0x, or SUCCEEDED -> REVERSED on a card dispute).
 *   CREATED  = row exists, before/while calling Stripe.
 *   PROCESSING = PaymentIntent created; waiting on `payment_intent.processing`
 *     (ACH only) / `payment_intent.succeeded` / `payment_intent.payment_failed`.
 *   PENDING_SETTLEMENT = ACH: `payment_intent.processing` landed — credited to
 *     EscrowAccount.pendingCents (NEVER availableCents; spec D7).
 *   SETTLED_HELD = ACH ONLY (C1): Stripe reports `payment_intent.succeeded`
 *     (true settlement per D7), but the amount STAYS in pendingCents — it does
 *     NOT move to availableCents yet. D7 only covers the ~2-business-day R01
 *     window; the real fraud vector is the EXTENDED unauthorized-return codes
 *     (R05/R07/R10), which a receiving bank can raise up to 60 days out. A
 *     configurable hold (`ESCROW_ACH_HOLD_DAYS`, default 5 business days)
 *     elapses before `releaseDueEscrowDeposits` performs the actual pending ->
 *     available move + ledger post. CARD deposits skip this state entirely —
 *     they are instantly available; card dispute/chargeback risk is a
 *     brand-debt concern U1's ledger core models, not a hold window.
 *   SUCCEEDED = the hold has cleared (or, for CARD, instant true settlement):
 *     pendingCents (if any) -> availableCents; posts DEPOSIT (+grossCents) and
 *     DEPOSIT_FEE (-feeCents) ledger lines (net effect = +netCreditedCents).
 *   FAILED = pre-settlement failure (`payment_intent.payment_failed`, or an
 *     R01 that arrives before `succeeded`) — removes any credited pendingCents,
 *     no ledger entry (nothing was ever available).
 *   REVERSED = a POST-settlement reversal. Two shapes, by WHEN it's caught:
 *     - during the ACH hold window (deposit is SETTLED_HELD): the whole point
 *       of C1 — pendingCents is simply released, NO ledger entry (nothing was
 *       ever credited to availableCents to reverse).
 *     - after the hold cleared / for CARD (deposit is SUCCEEDED): routed
 *       through U1's `recordBrandDebt` (lib/escrow/debt.ts, round-2 hardening
 *       H4) for netCreditedCents — debits whatever IS currently in
 *       availableCents (an audited ADJUSTMENT, not a raw column write), and
 *       if that doesn't fully cover it (the money was already reserved/paid
 *       out downstream — U3/U4 territory), records the uncovered remainder as
 *       an EscrowBrandDebt receivable and FREEZES the account — never let a
 *       bucket go negative (spec §3.1/§2.1 invariant). This is the "card
 *       dispute risk is a brand-debt concern" the coordinator's campaign
 *       directive names.
 *   Both shapes are reached ONLY via the escrow-specific charge.refunded /
 *   charge.dispute.created handlers below — the webhook route tries these
 *   BEFORE the generic plan/portfolio reversal alert and treats any match
 *   (including the deliberate pre-settlement no-op) as terminal, so an escrow
 *   deposit's dispute/refund can never fall through to that generic path
 *   (coordinator blocker M10).
 *
 * ─── Fee math ──────────────────────────────────────────────────────────────
 *   ACH: reuses `stripeAchFeeCents` verbatim from
 *   lib/stripe/connect-payouts-worker.ts (0.8%, capped $5 — spec: "do NOT
 *   re-derive").
 *   CARD: the spec's D1 fixes the POLICY (pass-through, shown before confirm)
 *   but gives no verbatim card rate/cap (only ACH's). Standard US Stripe card
 *   processing (2.9% + $0.30) is used here as a documented ASSUMPTION —
 *   flagged in the U2 build report for the owner/verifier to confirm or
 *   adjust before launch.
 *
 * ─── D6 (minimum deposit) ───────────────────────────────────────────────────
 *   Spec: "max($50, next-cycle estimate)". Only the $50 floor is enforced
 *   here — the "next-cycle estimate" half needs PayCycle-close awareness
 *   (U3's territory, not available to this unit) and is intentionally NOT
 *   implemented; flagged as a gap in the U2 build report.
 *
 * ─── Cross-unit gaps (flagged, not fixed here) ──────────────────────────────
 *   Spec §4.1 says these routes are "gated by resolveEffectivePayoutGate +
 *   escrowEnabled". `resolveEffectivePayoutGate` / the escrow kill switches
 *   (ESCROW_ENABLED / ESCROW_DEPOSITS_ENABLED) are explicitly U8's owned path
 *   (`lib/payout/launch-gate.ts`) and do not exist yet. This unit gates on
 *   `User.escrowEnabled` alone (already shipped by U1, defaults false —
 *   fail-closed for every brand until explicitly flipped). Once U8 lands, the
 *   deposit routes should ALSO check the fresh `ESCROW_DEPOSITS_ENABLED` kill
 *   switch — left as a `// TODO(U8)` at the gate call site.
 */
import type Stripe from "stripe";
import { getStripe } from "@/lib/stripe";
import { prisma } from "@/lib/prisma";
import type { EscrowDepositMethod, EscrowDepositStatus, ProviderEnvironment } from "@prisma/client";
import { getOrCreateEscrowAccountInTx } from "@/lib/escrow/account";
import { postLedgerEntryInTx } from "@/lib/escrow/ledger";
import { recordBrandDebt } from "@/lib/escrow/debt";
import { acquireEscrowAccountLock, ESCROW_TX_OPTIONS, type PrismaTx } from "@/lib/escrow/tx";
import { stripeAchFeeCents } from "@/lib/stripe/connect-payouts-worker";
import { getOrCreateStripeCustomer } from "@/lib/stripe-customer";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

// ─── Errors (this unit's own — do NOT extend lib/escrow/errors.ts, which is
// U1's owned file) ───────────────────────────────────────────────────────────

export class EscrowDepositError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class InvalidDepositAmountError extends EscrowDepositError {
  constructor(amountCents: unknown) {
    super(
      `Invalid deposit amount: ${String(amountCents)}c (must be an integer >= ${MIN_ESCROW_DEPOSIT_CENTS}c / $${(
        MIN_ESCROW_DEPOSIT_CENTS / 100
      ).toFixed(2)})`,
    );
  }
}

export class NoActiveFundingSourceError extends EscrowDepositError {
  constructor(brandId: string) {
    super(
      `Brand ${brandId} has no ACTIVE ACH funding source connected — connect a bank before making an ACH deposit`,
    );
  }
}

export class DepositIdempotencyKeyReusedError extends EscrowDepositError {
  constructor(idempotencyKey: string) {
    super(`idempotencyKey ${idempotencyKey} was already used for a different brand`);
  }
}

// ─── Fee math ────────────────────────────────────────────────────────────────

/** D6: max($50, next-cycle estimate) — see file header; only the $50 floor. */
export const MIN_ESCROW_DEPOSIT_CENTS = 5_000;

/** Standard US Stripe card rate — ASSUMPTION, see file header. */
export const STRIPE_CARD_FEE_BPS = 290; // 2.9%
export const STRIPE_CARD_FEE_FIXED_CENTS = 30; // $0.30

export function computeCardDepositFeeCents(grossCents: number): number {
  if (grossCents <= 0) return 0;
  return Math.ceil((grossCents * STRIPE_CARD_FEE_BPS) / 10_000) + STRIPE_CARD_FEE_FIXED_CENTS;
}

/** ACH fee: verbatim reuse of the existing 0.8%-capped-$5 formula (spec: do NOT re-derive). */
export function computeAchDepositFeeCents(grossCents: number): number {
  return stripeAchFeeCents(grossCents);
}

export function computeDepositFeeCents(
  method: "CARD" | "ACH_DEBIT",
  grossCents: number,
): number {
  return method === "ACH_DEBIT"
    ? computeAchDepositFeeCents(grossCents)
    : computeCardDepositFeeCents(grossCents);
}

export interface EscrowDepositPreview {
  method: "CARD" | "ACH_DEBIT";
  grossCents: number;
  feeCents: number;
  netCreditedCents: number;
  belowMinimum: boolean;
  minimumCents: number;
}

/**
 * Fee preview (spec §4.1 `POST /deposit/preview`) — pure, stateless. `amountCents`
 * is interpreted as the GROSS amount the brand will be charged/debited; the fee
 * is subtracted from it to get what actually lands in escrow (netCreditedCents),
 * per the EscrowDeposit schema doc comment ("netCreditedCents = grossCents -
 * feeCents"). Does NOT throw on a below-minimum amount — `belowMinimum` lets the
 * caller show why, while `createEscrowDeposit` hard-rejects it.
 */
export function previewEscrowDeposit(input: {
  method: "CARD" | "ACH_DEBIT";
  amountCents: number;
}): EscrowDepositPreview {
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
    throw new InvalidDepositAmountError(input.amountCents);
  }
  const feeCents = computeDepositFeeCents(input.method, input.amountCents);
  const netCreditedCents = input.amountCents - feeCents;
  // Coordinator blocker M18: NEVER return/allow a zero-or-negative net credit.
  // Unreachable through the public API once MIN_ESCROW_DEPOSIT_CENTS is
  // enforced (fees are always a small fraction of $50), but this function is
  // also called directly (bypassing the route's amount floor) and the fee
  // formula's own boundary is genuinely adversarial at tiny amounts — e.g.
  // CARD at 1c: fee = ceil(1*290/10000)+30 = 31c > 1c gross. Fail loud rather
  // than silently crediting a negative/zero amount.
  if (netCreditedCents <= 0) {
    throw new InvalidDepositAmountError(input.amountCents);
  }
  return {
    method: input.method,
    grossCents: input.amountCents,
    feeCents,
    netCreditedCents,
    belowMinimum: input.amountCents < MIN_ESCROW_DEPOSIT_CENTS,
    minimumCents: MIN_ESCROW_DEPOSIT_CENTS,
  };
}

// ─── ACH settlement hold window (coordinator campaign blocker C1) ───────────

const DEFAULT_ACH_HOLD_BUSINESS_DAYS = 5;

/** `ESCROW_ACH_HOLD_DAYS` (business days) — env-configurable, defaults to 5. */
export function achHoldBusinessDays(): number {
  const raw = process.env.ESCROW_ACH_HOLD_DAYS;
  const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_ACH_HOLD_BUSINESS_DAYS;
}

/** Adds `businessDays` (Mon-Fri, UTC) to `start`. Pure — no holiday calendar
 * (a holiday landing inside the window only makes the hold marginally longer,
 * never shorter, so it is conservative in the direction that matters for a
 * fraud-return hold). */
export function addBusinessDays(start: Date, businessDays: number): Date {
  const result = new Date(start.getTime());
  let remaining = businessDays;
  while (remaining > 0) {
    result.setUTCDate(result.getUTCDate() + 1);
    const day = result.getUTCDay(); // 0 = Sunday, 6 = Saturday
    if (day !== 0 && day !== 6) remaining -= 1;
  }
  return result;
}

// ─── Livemode (coordinator campaign blocker H11) ────────────────────────────

/** Same key-prefix check the webhook route's `appStripeLivemode()` uses. */
function currentStripeLivemode(): boolean {
  return process.env.STRIPE_SECRET_KEY?.startsWith("sk_live_") === true;
}

/**
 * The `EscrowAccount.providerEnvironment` (U1 round-2, H11) counterpart of
 * `currentStripeLivemode()` — SAME underlying check, different vocabulary.
 * Passed to `getOrCreateEscrowAccountInTx` when an account is lazily created
 * so every `EscrowLedgerEntry` this unit's deposits generate (denormalized
 * from the account at write time — see lib/escrow/ledger.ts) is stamped with
 * the environment that ACTUALLY matches this deposit's own `livemode` value.
 * A brand's escrow account is created once and its `providerEnvironment` is
 * immutable thereafter, so this alignment only matters at first-deposit time
 * — a deployment never mixes Stripe key modes for the same running process.
 */
function currentProviderEnvironment(): ProviderEnvironment {
  return currentStripeLivemode() ? "LIVE" : "SANDBOX";
}

/** Audit-trail sentinel for escrow ledger writes triggered by an incoming
 * Stripe webhook rather than a human admin action (ADJUSTMENT's `createdById`
 * is required/audited regardless of trigger source — see lib/escrow/debt.ts). */
const ESCROW_WEBHOOK_SYSTEM_ACTOR = "system:stripe-webhook";

// ─── Create ──────────────────────────────────────────────────────────────────

type EscrowDepositRow = Awaited<ReturnType<typeof prisma.escrowDeposit.findUniqueOrThrow>>;

export interface CreateEscrowDepositInput {
  brandId: string;
  method: "CARD" | "ACH_DEBIT";
  amountCents: number;
  /** Caller-supplied (route-level) idempotency key — a retried create request
   * with the SAME key returns the SAME deposit instead of creating a duplicate
   * Stripe PaymentIntent / row. */
  idempotencyKey: string;
}

export interface CreateEscrowDepositResult {
  deposit: EscrowDepositRow;
  /** CARD: present — the brand's browser confirms with Stripe.js. ACH: null
   * — the debit is confirmed off-session server-side (mirrors the existing
   * BrandFundingSource-backed cycle funding job). */
  clientSecret: string | null;
}

/** Sole entrypoint: creates (or replays) an EscrowDeposit + its Stripe PaymentIntent. */
export async function createEscrowDeposit(
  input: CreateEscrowDepositInput,
): Promise<CreateEscrowDepositResult> {
  if (!Number.isInteger(input.amountCents) || input.amountCents < MIN_ESCROW_DEPOSIT_CENTS) {
    throw new InvalidDepositAmountError(input.amountCents);
  }

  const existing = await prisma.escrowDeposit.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
  });
  if (existing) {
    if (existing.brandId !== input.brandId) {
      throw new DepositIdempotencyKeyReusedError(input.idempotencyKey);
    }
    return {
      deposit: existing,
      clientSecret: await resolveClientSecretForExistingDeposit(existing),
    };
  }

  const account = await prisma.$transaction(
    (tx) => getOrCreateEscrowAccountInTx(tx, input.brandId, currentProviderEnvironment()),
    ESCROW_TX_OPTIONS,
  );
  const { feeCents, netCreditedCents } = previewEscrowDeposit({
    method: input.method,
    amountCents: input.amountCents,
  });

  const deposit = await prisma.escrowDeposit.create({
    data: {
      escrowAccountId: account.id,
      brandId: input.brandId,
      method: input.method,
      grossCents: input.amountCents,
      feeCents,
      netCreditedCents,
      status: "CREATED",
      idempotencyKey: input.idempotencyKey,
      // Coordinator blocker H11.
      livemode: currentStripeLivemode(),
    },
  });

  try {
    return input.method === "CARD"
      ? await createCardDepositPaymentIntent(deposit)
      : await createAchDepositPaymentIntent(deposit);
  } catch (err) {
    // Best-effort: don't leave the row hanging CREATED forever with no PI —
    // a caller retry with the SAME idempotencyKey would otherwise find this
    // row and try to "resolve" a client secret that never existed. FAILED is
    // terminal for this row; the brand must submit a NEW deposit.
    await prisma.escrowDeposit
      .updateMany({
        where: { id: deposit.id, status: "CREATED" },
        data: {
          status: "FAILED",
          failureReason: err instanceof Error ? err.message : String(err),
        },
      })
      .catch(() => {});
    throw err;
  }
}

/** A replayed create (same idempotencyKey) — the PI already exists, so refetch its client_secret. */
async function resolveClientSecretForExistingDeposit(
  deposit: EscrowDepositRow,
): Promise<string | null> {
  if (deposit.method !== "CARD" || !deposit.stripePaymentIntentId) return null;
  if (deposit.status !== "CREATED" && deposit.status !== "PROCESSING") return null;
  const pi = await getStripe().paymentIntents.retrieve(deposit.stripePaymentIntentId);
  return pi.client_secret;
}

async function createCardDepositPaymentIntent(
  deposit: EscrowDepositRow,
): Promise<CreateEscrowDepositResult> {
  const brand = await prisma.user.findUniqueOrThrow({
    where: { id: deposit.brandId },
    select: { id: true, email: true, name: true, stripeCustomerId: true },
  });
  const customerId = await getOrCreateStripeCustomer(brand);

  const pi = await getStripe().paymentIntents.create(
    {
      amount: deposit.grossCents,
      currency: "usd",
      customer: customerId,
      payment_method_types: ["card"],
      metadata: {
        kind: "escrow_deposit",
        escrowDepositId: deposit.id,
        brandId: deposit.brandId,
      },
    } satisfies Stripe.PaymentIntentCreateParams,
    { idempotencyKey: `escrow-deposit-pi:${deposit.id}` },
  );

  const updated = await prisma.escrowDeposit.update({
    where: { id: deposit.id },
    data: { stripePaymentIntentId: pi.id, status: "PROCESSING" },
  });
  return { deposit: updated, clientSecret: pi.client_secret };
}

async function createAchDepositPaymentIntent(
  deposit: EscrowDepositRow,
): Promise<CreateEscrowDepositResult> {
  // ACH deposits reuse the brand's ALREADY-CONNECTED persistent bank
  // (BrandFundingSource — the same Financial Connections + mandate SetupIntent
  // flow the pay-cycle funding rail uses; spec §2.5, "same Stripe PaymentIntent
  // + idempotency-key + status-machine shape"). No new "connect a bank for
  // escrow" flow — this unit does not own BrandFundingSource.
  const source = await prisma.brandFundingSource.findUnique({
    where: { brandId: deposit.brandId },
    select: {
      status: true,
      stripeCustomerId: true,
      stripePaymentMethodId: true,
      stripeMandateId: true,
    },
  });
  if (!source || source.status !== "ACTIVE" || !source.stripePaymentMethodId) {
    await prisma.escrowDeposit.updateMany({
      where: { id: deposit.id, status: "CREATED" },
      data: { status: "FAILED", failureReason: "No ACTIVE ACH funding source connected" },
    });
    throw new NoActiveFundingSourceError(deposit.brandId);
  }

  // Mirrors lib/stripe/connect-payouts-worker.ts's runStripeConnectFundJob PI
  // create verbatim (off-session confirm against the saved mandate).
  const pi = await getStripe().paymentIntents.create(
    {
      amount: deposit.grossCents,
      currency: "usd",
      customer: source.stripeCustomerId,
      payment_method: source.stripePaymentMethodId,
      payment_method_types: ["us_bank_account"],
      confirm: true,
      off_session: true,
      ...(source.stripeMandateId ? { mandate: source.stripeMandateId } : {}),
      metadata: {
        kind: "escrow_deposit",
        escrowDepositId: deposit.id,
        brandId: deposit.brandId,
      },
    } satisfies Stripe.PaymentIntentCreateParams,
    { idempotencyKey: `escrow-deposit-pi:${deposit.id}` },
  );

  const nextStatus: EscrowDepositStatus =
    pi.status === "requires_payment_method" || pi.status === "canceled"
      ? "FAILED"
      : pi.status === "succeeded"
        ? "SUCCEEDED" // rare synchronous instant settle; webhook replay is idempotent
        : "PROCESSING";

  if (nextStatus === "FAILED") {
    await prisma.escrowDeposit.updateMany({
      where: { id: deposit.id, status: "CREATED" },
      data: {
        stripePaymentIntentId: pi.id,
        status: "FAILED",
        failureReason: `ACH PaymentIntent ${pi.id} is ${pi.status}`,
      },
    });
    throw new EscrowDepositError(`ACH PaymentIntent ${pi.id} came back ${pi.status}`);
  }

  const updated = await prisma.escrowDeposit.update({
    where: { id: deposit.id },
    data: { stripePaymentIntentId: pi.id, status: nextStatus },
  });
  return { deposit: updated, clientSecret: null };
}

// ─── Read ────────────────────────────────────────────────────────────────────

export async function getEscrowDepositForBrand(
  depositId: string,
  brandId: string,
): Promise<EscrowDepositRow | null> {
  const deposit = await prisma.escrowDeposit.findUnique({ where: { id: depositId } });
  if (!deposit || deposit.brandId !== brandId) return null;
  return deposit;
}

// ─── Ledger posting helpers ───────────────────────────────────────────────────

/**
 * pendingCents is written ONLY by this unit (U1 explicitly leaves it alone —
 * see EscrowAccount.pendingCents's schema doc comment). Coordinator blocker
 * M11: this is NOT a ledger entry (no idempotencyKey uniqueness to lean on),
 * so its idempotency guard is structurally different but equally strict —
 * EVERY caller gates the call behind its own version/CAS-guarded update on
 * the EscrowDeposit row's `status` FIRST (inside the SAME transaction), and
 * only calls this if that CAS won the race. The deposit-row status transition
 * is therefore the "idempotency key" for a pendingCents mutation: a
 * duplicate/out-of-order webhook redelivery loses the CAS and never reaches
 * this function a second time for the same event. Every call site:
 *   - handleEscrowDepositPaymentIntentProcessing (+grossCents, ACH only)
 *   - handleEscrowDepositPaymentIntentSucceeded (+grossCents, ACH, when
 *     succeeded arrives without a prior processing event)
 *   - handleEscrowDepositPaymentIntentFailed (-grossCents, pre-settlement)
 *   - releaseDueEscrowDeposits (-grossCents, hold window elapsed — C1)
 *   - reverseHeldEscrowDeposit (-grossCents, reversed DURING the hold — C1)
 * Also reuses U1's per-account advisory lock so this can never race a
 * concurrent postLedgerEntryInTx on the SAME account. See
 * `deriveEscrowPendingCentsFromDeposits` for the read-side (M11's other half
 * — an independent derivation U7 can replay against this cache).
 */
async function adjustPendingCentsInTx(
  tx: PrismaTx,
  escrowAccountId: string,
  deltaCents: number,
): Promise<void> {
  await acquireEscrowAccountLock(tx, escrowAccountId);
  const account = await tx.escrowAccount.findUnique({ where: { id: escrowAccountId } });
  if (!account) throw new EscrowDepositError(`EscrowAccount not found: ${escrowAccountId}`);
  const nextPending = account.pendingCents + deltaCents;
  if (nextPending < 0) {
    throw new EscrowDepositError(
      `EscrowAccount ${escrowAccountId} pendingCents would go negative (have ${account.pendingCents}c, delta ${deltaCents}c)`,
    );
  }
  const result = await tx.escrowAccount.updateMany({
    where: { id: escrowAccountId, version: account.version },
    data: { pendingCents: nextPending, version: { increment: 1 } },
  });
  if (result.count !== 1) {
    throw new EscrowDepositError(
      `EscrowAccount ${escrowAccountId} version changed concurrently while adjusting pendingCents — retry`,
    );
  }
}

// ─── Webhook handlers (escrow-branch only; called from app/api/stripe/webhook) ─
// (Freezing on a reversal that can't be fully covered is now U1's own
// recordBrandDebt primitive — lib/escrow/debt.ts — used by
// reverseSettledEscrowDeposit below. No local freeze helper needed here.)

function isEscrowDepositMethod(method: EscrowDepositMethod): method is "ACH_DEBIT" {
  return method === "ACH_DEBIT";
}

/**
 * ACH ONLY. `payment_intent.processing` — the debit is in flight but NOT yet
 * settled. Credits pendingCents (never availableCents — spec D7). Idempotent:
 * the deposit-row status CAS (CREATED/PROCESSING -> PENDING_SETTLEMENT) is the
 * guard, so a replay that finds the row already past PROCESSING is a no-op —
 * pendingCents is credited AT MOST once per deposit.
 */
export async function handleEscrowDepositPaymentIntentProcessing(
  paymentIntent: Stripe.PaymentIntent,
  eventAccount?: string | null,
): Promise<{ matched: boolean }> {
  // Escrow deposit PaymentIntents are always PLATFORM-account (created with no
  // `stripeAccount` option) — a connected-account event is never ours.
  if (eventAccount) return { matched: false };

  const deposit = await prisma.escrowDeposit.findUnique({
    where: { stripePaymentIntentId: paymentIntent.id },
  });
  if (!deposit || !isEscrowDepositMethod(deposit.method)) return { matched: false };

  await prisma.$transaction(
    async (tx) => {
      const claim = await tx.escrowDeposit.updateMany({
        where: { id: deposit.id, status: { in: ["CREATED", "PROCESSING"] } },
        data: { status: "PENDING_SETTLEMENT" },
      });
      if (claim.count !== 1) return; // already advanced — idempotent no-op
      await adjustPendingCentsInTx(tx, deposit.escrowAccountId, deposit.grossCents);
    },
    ESCROW_TX_OPTIONS,
  );
  return { matched: true };
}

/**
 * Posts the DEPOSIT (+grossCents) + DEPOSIT_FEE (-feeCents) ledger lines that
 * actually credit availableCents (net = +netCreditedCents). Shared by the
 * CARD instant-succeed path and the ACH hold-release path
 * (`releaseDueEscrowDeposits`) so there is exactly ONE place that ever posts
 * a deposit's success ledger entries — same idempotencyKey shape either way,
 * so a duplicate call from either caller is a safe no-op (ledger core's own
 * unique-key guard).
 */
async function postDepositSuccessLedgerEntries(
  tx: PrismaTx,
  deposit: EscrowDepositRow,
): Promise<void> {
  // U1 round-2 (M4): brandId is server-derived from the account inside
  // postLedgerEntryInTx — never passed by the caller.
  await postLedgerEntryInTx(tx, {
    escrowAccountId: deposit.escrowAccountId,
    type: "DEPOSIT",
    amountCents: deposit.grossCents,
    refType: "DEPOSIT",
    refId: deposit.id,
    idempotencyKey: `escrow-deposit:${deposit.id}:DEPOSIT`,
    memo: `Escrow deposit ${deposit.id} settled (${deposit.method})`,
  });
  if (deposit.feeCents > 0) {
    await postLedgerEntryInTx(tx, {
      escrowAccountId: deposit.escrowAccountId,
      type: "DEPOSIT_FEE",
      amountCents: -deposit.feeCents,
      refType: "DEPOSIT",
      refId: deposit.id,
      idempotencyKey: `escrow-deposit:${deposit.id}:DEPOSIT_FEE`,
      memo: `Provider fee on escrow deposit ${deposit.id} (${deposit.method})`,
    });
  }
}

/**
 * `payment_intent.succeeded` — TRUE settlement (spec D7). CARD: usually the
 * very next event after create; goes straight to SUCCEEDED (instant, no hold
 * — card dispute risk is a brand-debt concern, not this unit's). ACH: fires
 * once the debit has cleared the ACH network, but per coordinator blocker C1
 * this does NOT yet move pendingCents -> availableCents — it enters
 * SETTLED_HELD (the fraud-return hold window); `releaseDueEscrowDeposits`
 * performs the actual credit once the hold elapses. Idempotent: the
 * deposit-row status CAS is the primary guard (SETTLED_HELD/SUCCEEDED/FAILED/
 * REVERSED are all treated as terminal-for-this-event, so a duplicate or
 * out-of-order redelivery is a safe no-op); the ledger's own idempotencyKey
 * uniqueness is a second, independent guard on the CARD path.
 */
export async function handleEscrowDepositPaymentIntentSucceeded(
  paymentIntent: Stripe.PaymentIntent,
  eventAccount?: string | null,
): Promise<{ matched: boolean }> {
  if (eventAccount) return { matched: false };

  const deposit = await prisma.escrowDeposit.findUnique({
    where: { stripePaymentIntentId: paymentIntent.id },
  });
  if (!deposit) return { matched: false };
  if (
    deposit.status === "SUCCEEDED" ||
    deposit.status === "FAILED" ||
    deposit.status === "REVERSED" ||
    deposit.status === "SETTLED_HELD"
  ) {
    return { matched: true }; // terminal-for-this-event — replay/out-of-order no-op
  }

  if (deposit.method === "CARD") {
    await prisma.$transaction(
      async (tx) => {
        const claim = await tx.escrowDeposit.updateMany({
          where: { id: deposit.id, status: { in: ["CREATED", "PROCESSING"] } },
          data: { status: "SUCCEEDED", availableAt: new Date() },
        });
        if (claim.count !== 1) return; // lost the race
        await postDepositSuccessLedgerEntries(tx, deposit);
      },
      ESCROW_TX_OPTIONS,
    );
    return { matched: true };
  }

  // ACH_DEBIT (coordinator blocker C1): settled per Stripe, but enters the
  // fraud-return HOLD window — NOT credited to availableCents yet. pendingCents
  // stays (or becomes) credited; the ledger post is deferred to
  // releaseDueEscrowDeposits once holdUntil elapses.
  const wasPendingSettlement = deposit.status === "PENDING_SETTLEMENT";
  const holdUntil = addBusinessDays(new Date(), achHoldBusinessDays());

  await prisma.$transaction(
    async (tx) => {
      const claim = await tx.escrowDeposit.updateMany({
        where: { id: deposit.id, status: { in: ["CREATED", "PROCESSING", "PENDING_SETTLEMENT"] } },
        data: { status: "SETTLED_HELD", holdUntil },
      });
      if (claim.count !== 1) return; // lost the race
      if (!wasPendingSettlement) {
        // Out-of-order delivery: succeeded arrived before (or instead of) the
        // processing event — credit pendingCents now so the money is visible
        // (as pending, never available) throughout the hold window either way.
        await adjustPendingCentsInTx(tx, deposit.escrowAccountId, deposit.grossCents);
      }
    },
    ESCROW_TX_OPTIONS,
  );
  return { matched: true };
}

export interface ReleaseDueEscrowDepositsResult {
  released: number;
  depositIds: string[];
}

/**
 * Coordinator blocker C1's payoff: sweeps every ACH deposit whose fraud-return
 * hold has elapsed (`status = SETTLED_HELD AND holdUntil <= now`), finally
 * moving its grossCents from pendingCents -> availableCents and posting the
 * DEPOSIT + DEPOSIT_FEE ledger lines (spec D7). Idempotent per deposit (status
 * CAS: a concurrent/duplicate sweep that loses the race on a given row is a
 * clean no-op), so it is safe to call from multiple overlapping ticks.
 *
 * NOT wired to any scheduler by this unit — U2 owns lib/escrow/deposits.ts +
 * the brand-facing routes only, and `worker/` (a separate Railway deployable
 * per this repo's CLAUDE.md) is out of this unit's owned paths. A worker/cron
 * tick — most naturally alongside U4's disbursement tick or U7's
 * reconciliation job, since both already run on a schedule — must call this
 * function on an interval (e.g. hourly) for a hold to ever actually release.
 * Flagged as a cross-unit wiring gap in the U2 build report.
 */
export async function releaseDueEscrowDeposits(
  now: Date = new Date(),
): Promise<ReleaseDueEscrowDepositsResult> {
  const due = await prisma.escrowDeposit.findMany({
    where: { status: "SETTLED_HELD", holdUntil: { lte: now } },
  });

  const releasedIds: string[] = [];
  for (const deposit of due) {
    await prisma.$transaction(
      async (tx) => {
        const claim = await tx.escrowDeposit.updateMany({
          where: { id: deposit.id, status: "SETTLED_HELD" },
          data: { status: "SUCCEEDED", availableAt: new Date() },
        });
        if (claim.count !== 1) return; // lost the race to a concurrent sweep
        await adjustPendingCentsInTx(tx, deposit.escrowAccountId, -deposit.grossCents);
        await postDepositSuccessLedgerEntries(tx, deposit);
        releasedIds.push(deposit.id);
      },
      ESCROW_TX_OPTIONS,
    );
  }
  return { released: releasedIds.length, depositIds: releasedIds };
}

/**
 * Coordinator blocker M11: `EscrowAccount.pendingCents` must be independently
 * derivable from EscrowDeposit rows (not merely trusted as a cache) for U7's
 * reconciliation replay. Sums grossCents over every deposit whose money is
 * CURRENTLY sitting in pendingCents: PENDING_SETTLEMENT (in flight, not yet
 * Stripe-settled) and SETTLED_HELD (Stripe-settled but still inside the C1
 * fraud-return hold). This is the exact inverse of what
 * handleEscrowDepositPaymentIntentProcessing / …Succeeded (ACH) /
 * releaseDueEscrowDeposits credit/debit — see those for the write side.
 */
export async function deriveEscrowPendingCentsFromDeposits(
  escrowAccountId: string,
): Promise<number> {
  const rows = await prisma.escrowDeposit.findMany({
    where: { escrowAccountId, status: { in: ["PENDING_SETTLEMENT", "SETTLED_HELD"] } },
    select: { grossCents: true },
  });
  return rows.reduce((sum, r) => sum + r.grossCents, 0);
}

/**
 * `payment_intent.payment_failed` — a PRE-settlement failure (includes an R01
 * that arrives before `succeeded`). Terminal FAILED; removes any credited
 * pendingCents. Never overwrites a deposit that already advanced past
 * PENDING_SETTLEMENT (a late/out-of-order failed event after a genuine success
 * must not clobber SETTLED_HELD/SUCCEEDED — mirrors the funding worker's H1
 * guard; a settled-then-returned deposit is handled by the escrow-specific
 * charge.refunded reversal path instead, not this one).
 */
export async function handleEscrowDepositPaymentIntentFailed(
  paymentIntent: Stripe.PaymentIntent,
  eventAccount?: string | null,
): Promise<{ matched: boolean }> {
  if (eventAccount) return { matched: false };

  const deposit = await prisma.escrowDeposit.findUnique({
    where: { stripePaymentIntentId: paymentIntent.id },
  });
  if (!deposit) return { matched: false };
  if (
    deposit.status === "SUCCEEDED" ||
    deposit.status === "FAILED" ||
    deposit.status === "REVERSED" ||
    deposit.status === "SETTLED_HELD"
  ) {
    return { matched: true }; // terminal / already-settled — no-op
  }

  const wasPendingSettlement = deposit.status === "PENDING_SETTLEMENT";
  const failureReason =
    paymentIntent.last_payment_error?.message ??
    `PaymentIntent ${paymentIntent.id} failed (${paymentIntent.status})`;

  await prisma.$transaction(
    async (tx) => {
      const claim = await tx.escrowDeposit.updateMany({
        where: { id: deposit.id, status: { in: ["CREATED", "PROCESSING", "PENDING_SETTLEMENT"] } },
        data: { status: "FAILED", failureReason },
      });
      if (claim.count !== 1) return;
      if (wasPendingSettlement) {
        await adjustPendingCentsInTx(tx, deposit.escrowAccountId, -deposit.grossCents);
      }
    },
    ESCROW_TX_OPTIONS,
  );

  await recordAlert({
    severity: "WARN",
    source: ALERT_SOURCES.API_BRAND_ESCROW_DEPOSIT,
    code: ALERT_CODES.ESCROW_DEPOSIT_FAILED,
    message: `Escrow deposit ${deposit.id} (brand ${deposit.brandId}, ${deposit.method}) failed pre-settlement: ${failureReason}`,
    entityType: "escrowDeposit",
    entityId: deposit.id,
    context: {
      depositId: deposit.id,
      brandId: deposit.brandId,
      method: deposit.method,
      grossCents: deposit.grossCents,
      paymentIntentId: paymentIntent.id,
    },
  });
  return { matched: true };
}

/**
 * Shared POST-settlement reversal path (spec §3.1): a card dispute
 * (`charge.dispute.created`) or a late ACH return/R01 (`charge.refunded`) on a
 * deposit that already reached SUCCEEDED (money already credited).
 *
 * Routed through U1 round-2's `recordBrandDebt` (lib/escrow/debt.ts, H4) for
 * the FULL netCreditedCents that was originally credited — this is the
 * "card dispute risk is a brand-debt concern" the coordinator's campaign
 * directive names. `recordBrandDebt` debits whatever IS currently in
 * availableCents (an audited ADJUSTMENT — REFUND_TO_BRAND was this unit's own
 * pre-round-2 approximation of the same idea) and, if that doesn't fully
 * cover it (the money was already reserved/paid out downstream — U3/U4
 * territory), records the shortfall as an `EscrowBrandDebt` receivable AND
 * freezes the account in the SAME transaction — never let a bucket go
 * negative (spec §3.1/§2.1 invariant), and never lose track of what's owed.
 */
async function reverseSettledEscrowDeposit(
  deposit: EscrowDepositRow,
  kind: "refunded" | "disputed",
  stripeObjectId: string,
): Promise<void> {
  // U1 round-3 (B2): recordBrandDebt's idempotencyKey now ALSO guards debt-row
  // creation (EscrowBrandDebt.sourceIdempotencyKey, unique), not just the
  // debit-to-zero ledger entry — so this key must be stable across a replay
  // of the SAME clawback event but must NOT collide across two genuinely
  // DIFFERENT Stripe objects. Keyed on the triggering charge/dispute id (not
  // just the deposit id, which the pre-round-3 key used) — consistent with
  // this file's existing `escrow-deposit:${id}:{TYPE}` convention, extended
  // with the object id for the extra specificity a replay-safe clawback key
  // needs. In practice a given deposit is reversed at most once (the outer
  // dispatch's SUCCEEDED-only gate already prevents a second attempt once
  // status flips to REVERSED), but this key is what protects the rare
  // concurrent-delivery race where two redeliveries of the SAME event both
  // read SUCCEEDED before either commits — see the "replayed reversal ->
  // one debt" regression test.
  const debtKey = `escrow-deposit:${deposit.id}:BRAND_DEBT:${stripeObjectId}`;
  const kindLabel = kind === "refunded" ? "refund/return" : "dispute";

  const result = await recordBrandDebt({
    escrowAccountId: deposit.escrowAccountId,
    totalOwedCents: deposit.netCreditedCents,
    idempotencyKey: debtKey,
    refType: "DEPOSIT",
    refId: deposit.id,
    reason: `Escrow deposit ${deposit.id} reversed post-settlement (${kindLabel}, Stripe object ${stripeObjectId})`,
    createdById: ESCROW_WEBHOOK_SYSTEM_ACTOR,
  });

  await prisma.escrowDeposit.updateMany({
    where: { id: deposit.id, status: "SUCCEEDED" },
    data: {
      status: "REVERSED",
      failureReason: result.debt
        ? `Stripe ${stripeObjectId} (${kindLabel}) reversed this deposit after settlement — ${result.debt.amountCents}c could not be covered from available funds (recorded as EscrowBrandDebt ${result.debt.id}; account FROZEN).`
        : `Stripe ${stripeObjectId} (${kindLabel}) reversed this deposit after settlement`,
    },
  });

  if (result.debt) {
    await recordAlert({
      severity: "CRITICAL",
      source: ALERT_SOURCES.API_BRAND_ESCROW_DEPOSIT,
      code: ALERT_CODES.ESCROW_NEGATIVE_GUARD,
      message: `Escrow deposit ${deposit.id} (brand ${deposit.brandId}) was ${kindLabel === "dispute" ? "disputed" : "refunded"} post-settlement (${stripeObjectId}) — ${result.debt.amountCents}c could not be covered from available funds. Recorded as EscrowBrandDebt ${result.debt.id}; account FROZEN. Repay via lib/escrow/debt.ts's repayBrandDebt once collected.`,
      entityType: "escrowAccount",
      entityId: deposit.escrowAccountId,
      context: {
        depositId: deposit.id,
        brandId: deposit.brandId,
        netCreditedCents: deposit.netCreditedCents,
        stripeObjectId,
        kind,
        debtId: result.debt.id,
        debtAmountCents: result.debt.amountCents,
      },
    });
    return;
  }

  await recordAlert({
    severity: "ERROR",
    source: ALERT_SOURCES.API_BRAND_ESCROW_DEPOSIT,
    code: ALERT_CODES.ESCROW_DEPOSIT_FAILED,
    message: `Escrow deposit ${deposit.id} (brand ${deposit.brandId}, ${deposit.method}) was ${kindLabel === "dispute" ? "disputed" : "refunded"} AFTER settlement (${stripeObjectId}) — ${deposit.netCreditedCents}c reversed out of escrow.`,
    entityType: "escrowDeposit",
    entityId: deposit.id,
    context: {
      depositId: deposit.id,
      brandId: deposit.brandId,
      method: deposit.method,
      netCreditedCents: deposit.netCreditedCents,
      stripeObjectId,
      kind,
    },
  });
}

/**
 * Coordinator blocker C1's other payoff: a return/dispute caught WHILE the
 * deposit is still SETTLED_HELD (inside the hold window, before
 * releaseDueEscrowDeposits ever touched availableCents) needs NO ledger
 * reversal at all — nothing was ever posted to available. Just release the
 * pendingCents credit and mark REVERSED. Far cheaper/safer than
 * `reverseSettledEscrowDeposit`'s post-availableCents path, and can never hit
 * the negative-balance guard (the money was never spendable).
 */
async function reverseHeldEscrowDeposit(
  deposit: EscrowDepositRow,
  kind: "refunded" | "disputed",
  stripeObjectId: string,
): Promise<void> {
  const kindLabel = kind === "refunded" ? "refund/return" : "dispute";

  await prisma.$transaction(
    async (tx) => {
      const claim = await tx.escrowDeposit.updateMany({
        where: { id: deposit.id, status: "SETTLED_HELD" },
        data: {
          status: "REVERSED",
          failureReason: `Stripe ${stripeObjectId} (${kindLabel}) reversed this deposit DURING the ACH hold window — released before it ever became available`,
        },
      });
      if (claim.count !== 1) return; // already resolved concurrently
      await adjustPendingCentsInTx(tx, deposit.escrowAccountId, -deposit.grossCents);
    },
    ESCROW_TX_OPTIONS,
  );

  await recordAlert({
    severity: "WARN",
    source: ALERT_SOURCES.API_BRAND_ESCROW_DEPOSIT,
    code: ALERT_CODES.ESCROW_DEPOSIT_FAILED,
    message: `Escrow deposit ${deposit.id} (brand ${deposit.brandId}, ${deposit.method}) was ${kindLabel === "dispute" ? "disputed" : "returned"} during the ACH hold window (${stripeObjectId}) — caught BEFORE it ever became available (the C1 hold window did its job; no ledger reversal was needed).`,
    entityType: "escrowDeposit",
    entityId: deposit.id,
    context: {
      depositId: deposit.id,
      brandId: deposit.brandId,
      method: deposit.method,
      grossCents: deposit.grossCents,
      stripeObjectId,
      kind,
    },
  });
}

/** The PaymentIntent id behind a charge — a bare id, an expanded PI, or null. */
function chargePaymentIntentId(charge: Stripe.Charge): string | null {
  const pi = charge.payment_intent;
  if (!pi) return null;
  return typeof pi === "string" ? pi : (pi.id ?? null);
}

/**
 * `charge.refunded` — matches an escrow deposit by its PaymentIntent id.
 * Three-way branch by WHEN the return arrives (coordinator blockers C1/M10):
 *   - SUCCEEDED (available; hold cleared, or CARD): the dangerous late-return
 *     case — full ledger reversal via reverseSettledEscrowDeposit.
 *   - SETTLED_HELD (ACH, still inside the hold window): C1's payoff — no
 *     ledger entry, just release pendingCents via reverseHeldEscrowDeposit.
 *   - anything else (pre-settlement, or already FAILED/REVERSED): a no-op
 *     here — payment_intent.payment_failed already handles the pre-settlement
 *     case, and a terminal row is a safe replay no-op.
 * EVERY branch returns matched:true so the webhook dispatch NEVER falls
 * through to the generic plan/portfolio reversal alert for an escrow deposit
 * (M10) — only a charge that matches NO EscrowDeposit at all returns false.
 */
export async function handleEscrowDepositChargeRefunded(
  charge: Stripe.Charge,
  eventAccount?: string | null,
): Promise<{ matched: boolean }> {
  if (eventAccount) return { matched: false };
  const paymentIntentId = chargePaymentIntentId(charge);
  if (!paymentIntentId) return { matched: false };

  const deposit = await prisma.escrowDeposit.findUnique({
    where: { stripePaymentIntentId: paymentIntentId },
  });
  if (!deposit) return { matched: false };

  if (deposit.status === "SUCCEEDED") {
    await reverseSettledEscrowDeposit(deposit, "refunded", charge.id);
    return { matched: true };
  }
  if (deposit.status === "SETTLED_HELD") {
    await reverseHeldEscrowDeposit(deposit, "refunded", charge.id);
    return { matched: true };
  }
  return { matched: true }; // pre-settlement / already-terminal — no-op here
}

/** The charge id behind a dispute — a bare id string or an expanded Charge. */
function disputeChargeId(dispute: Stripe.Dispute): string | null {
  const { charge } = dispute;
  if (!charge) return null;
  return typeof charge === "string" ? charge : (charge.id ?? null);
}

/**
 * `charge.dispute.created` — a CARD chargeback on a deposit. In practice this
 * only ever matches a SUCCEEDED CARD deposit (CARD skips SETTLED_HELD
 * entirely — see the state-machine header; ACH's post-settlement reversal
 * path is `charge.refunded`, not disputes). Branches on status the same way
 * as handleEscrowDepositChargeRefunded for defense-in-depth/consistency, and
 * — same as that handler — NEVER falls through to the generic reversal alert
 * for a matched escrow deposit (M10).
 */
export async function handleEscrowDepositChargeDisputeCreated(
  dispute: Stripe.Dispute,
  eventAccount?: string | null,
): Promise<{ matched: boolean }> {
  if (eventAccount) return { matched: false };
  const chargeId = disputeChargeId(dispute);
  if (!chargeId) return { matched: false };

  const charge =
    typeof dispute.charge === "object" && dispute.charge !== null
      ? (dispute.charge as Stripe.Charge)
      : await getStripe().charges.retrieve(chargeId);
  const paymentIntentId = chargePaymentIntentId(charge);
  if (!paymentIntentId) return { matched: false };

  const deposit = await prisma.escrowDeposit.findUnique({
    where: { stripePaymentIntentId: paymentIntentId },
  });
  if (!deposit) return { matched: false };

  if (deposit.status === "SUCCEEDED") {
    await reverseSettledEscrowDeposit(deposit, "disputed", dispute.id);
    return { matched: true };
  }
  if (deposit.status === "SETTLED_HELD") {
    await reverseHeldEscrowDeposit(deposit, "disputed", dispute.id);
    return { matched: true };
  }
  return { matched: true };
}
