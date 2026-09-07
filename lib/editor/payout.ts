/**
 * lib/editor/payout.ts — PAY ONE EDITOR FOR ONE DELIVERED JOB. FLAG-GATED, OFF.
 *
 * Owner spec Q13: "Paid per job, Ripple pays them." This is the money-movement
 * half. It is written, tested, and DISABLED: `EDITOR_PAYOUT_ENABLED` is absent
 * in every environment, and absent means refuse (`./payout-flag.ts`).
 *
 * ═══ ⛔ THIS IS NOT ESCROW, AND IT MUST NEVER TOUCH ESCROW ══════════════════
 * `EscrowAccount` / `EscrowLedgerEntry` / `EscrowDeposit` / `lib/escrow/**`
 * model BRAND-FUNDED CREATOR earnings — Ripple holding a THIRD PARTY's money,
 * which is the verified California escrow-licensing exposure behind the
 * standing "never flip PAYMENT_MODE" block (task #37). Paying an editor out of
 * RIPPLE'S OWN revenue for services rendered is an ordinary contractor payment
 * and a legally different thing (spec Q13, "An important legal distinction").
 *
 * Mixing them corrupts BOTH audits: escrow reconciliation would see entries
 * with no funding brand, and an editor-pay report would see brand float it has
 * no claim on. So: no escrow import anywhere in this file (asserted by
 * `./__tests__/payout.test.ts`), and no `Payment` / `PaymentTransaction` row.
 *
 * ⚠️ `PAYMENT_MODE` IS NOT READ HERE AND MUST NOT BECOME A REASON TO FLIP IT.
 * Editor pay is not blocked by #37 and equally does not unblock it.
 *
 * ═══ WHICH RAILS ═══════════════════════════════════════════════════════════
 * Q13: "Wise and PayPal rails already exist — reuse them; do NOT route editor
 * pay through the escrow tables." So this calls
 * `sendWisePayoutWithCredentials` / `sendPayPalPayoutWithCredentials` against
 * RIPPLE'S OWN platform credentials (`lib/payout/platform-credentials.ts`,
 * `PLATFORM_WISE_*` / `PLATFORM_PAYPAL_*`) — the same entry points the escrow
 * disbursement router uses for a platform-funded send. No third rail is built.
 *
 * ═══ WHO CALLS THIS — AND WHY NOTHING CALLS IT AUTOMATICALLY ═══════════════
 * ONE caller: the admin-only `POST /api/admin/editor-earnings` (surfaced by the
 * "Editor earnings" section of the admin Editors tab). A human picks an earning
 * and supplies the destination.
 *
 * There is deliberately NO automatic trigger — not at delivery, not on a cron —
 * and that is a data problem, not an omission of effort: this function takes the
 * destination as an ARGUMENT because nowhere in the schema stores an editor's
 * payout details, and where they live is entangled with the unresolved 1099 /
 * tax-residency question below (spec Q13: "Owner/counsel decision — flag, do not
 * implement a guess"). An automatic payer would therefore have to invent that
 * store, and would be sending Ripple's own money to a self-asserted address with
 * no human ever looking. ⚠️ CONSEQUENCE, STATED PLAINLY: turning
 * `EDITOR_PAYOUT_ENABLED` on does not, by itself, pay anybody — an admin must
 * also act. The flag remains NECESSARY for money to move (nothing else can move
 * it); it is not SUFFICIENT. Wiring an automatic trigger is a follow-up that
 * needs the owner's destination-storage decision first.
 *
 * ═══ THE ORDER OF THE GATES IS DELIBERATE ══════════════════════════════════
 * flag → row state → idempotency → CROSS-RAIL OVERPAY → destination →
 * credentials → provider.
 * The flag is FIRST and is checked before anything is read, so a disabled
 * deployment cannot even be observed doing payout-shaped work. Nothing below
 * the flag can run without it.
 *
 * ⚠️ THE OVERPAY GATE (D-2) IS THE ONLY ONE THAT LOOKS OUTSIDE THIS ROW, and
 * it exists because Ripple has TWO payout rails that share no key: this one,
 * and the owner PayPal'ing an `EditorWithdrawalRequest` by hand. A hand-settled
 * withdrawal leaves every earning underneath it `RECORDED` — so the per-row
 * gates above cannot see that the work was already paid for, and this rail
 * would send a second payment that cannot be un-sent. See the
 * `WOULD_OVERPAY_EDITOR` docblock for the conservation law it enforces.
 *
 * ═══ AND ONE WRITE THAT IS NOT A SEND ══════════════════════════════════════
 * `reinstateFailedEditorEarning` (D-3) moves a row FAILED → RECORDED. It is in
 * this module because `payout-write-ownership.test.ts` reserves the table to
 * two writers, NOT because it moves money — it does not, and it is deliberately
 * not behind the flag. See its own docblock.
 *
 * ⚠️ CONTRACTOR TAX HANDLING IS NOT IMPLEMENTED, ON PURPOSE. Spec Q13: US
 * editors crossing the annual reporting threshold need 1099 treatment, non-US
 * editors are a separate matter, and it is an "Owner/counsel decision — flag,
 * do not implement a guess." There is therefore NO W-9 collection, NO
 * year-to-date threshold accumulator, and NO 1099 reporting here. This is
 * flagged in the unit report; it must be resolved before the flag is turned on.
 *
 * lib-only + WORKER-SAFE: Prisma + the payout rails. No Next imports.
 */
import { prisma } from "@/lib/prisma";
import {
  getPlatformPayPalCredentials,
  getPlatformWiseCredentials,
  getPlatformWiseEffectiveMode,
} from "@/lib/payout/platform-credentials";
import { isUnresolvedPayPalSend } from "@/lib/payout/paypal-send-outcome";
import { sendPayPalPayoutWithCredentials } from "@/lib/payout/paypal-payouts";
import { sendWisePayoutWithCredentials } from "@/lib/payout/wise-payouts";
import {
  editorPayoutDisabledReason,
  isEditorPayoutEnabled,
  type PayoutEnv,
} from "./payout-flag";
// ⛳ D-2 — THE OTHER RAIL'S COMMITTED STATUSES, IMPORTED RATHER THAN RESTATED.
// `lib/editor/withdrawal.ts` subtracts exactly these two from an editor's
// available balance; the overpay guard below has to mean the same thing by
// "already spoken for" or the two rails drift apart again, which is the whole
// defect. The dependency runs ONE WAY ONLY (payout → withdrawal): withdrawal.ts
// must never import this module, and `withdrawal-moves-no-money.test.ts`
// asserts that, so this cannot become a cycle.
import { EDITOR_WITHDRAWAL_COMMITTED_STATUSES } from "./withdrawal";
import { createNotification } from "@/lib/notification-service";
import { formatCredits } from "@/lib/credits/cash-value";

/** Which existing rail pays this editor. No third option is ever added here. */
export type EditorPayoutRail = "WISE" | "PAYPAL";

/**
 * Where the money goes. Supplied by the CALLER, not looked up here.
 *
 * ⚠️ DELIBERATELY NOT RESOLVED FROM `CreatorPayoutInfo`. That table is keyed
 * `(creatorId, brandId)` — it models a BRAND paying a creator, and it is read
 * by the escrow/pay-cycle path. Reusing it with a synthetic brandId would put
 * editor payment details inside the brand-funded payout domain, which is
 * exactly the audit-mixing this module refuses to do. Where an editor's payment
 * details live (and the W-9 / tax-residency data that must be collected
 * alongside them) is entangled with the unresolved 1099 question above, so it is
 * an OWNER + COUNSEL decision, not one to guess at in a payout helper.
 */
export interface EditorPayoutDestination {
  rail: EditorPayoutRail;
  /** The editor's payout account email. */
  email: string;
  /** Legal name as it must appear to the provider. */
  name: string;
}

export type EditorPayoutRefusal =
  /** `EDITOR_PAYOUT_ENABLED` is absent, blank, or not affirmative. THE DEFAULT. */
  | "PAYOUTS_DISABLED"
  /** No such earning row. */
  | "EARNING_NOT_FOUND"
  /** Already carries a provider id — a completed send, never repeated. */
  | "ALREADY_PAID"
  /** The row is not in a payable state (e.g. a prior FAILED needs a human). */
  | "NOT_PAYABLE"
  /** Amount is zero or negative — never call a provider with it. */
  | "INVALID_AMOUNT"
  /** Ripple's own PLATFORM_* provider credentials are absent on this service. */
  | "PLATFORM_CREDENTIALS_MISSING"
  /** The provider refused the send. Definitive: money did NOT move. */
  | "PROVIDER_REJECTED"
  /**
   * The send's outcome is UNKNOWN — a timeout or 5xx after the request went
   * out. Money may or may not have moved. The row is deliberately left as it
   * was (NOT marked FAILED, NOT marked PAID) because both would be a lie, and
   * a human must reconcile against the provider before anything else happens.
   */
  | "PROVIDER_UNRESOLVED"
  /**
   * A concurrent caller stamped this row with a DIFFERENT provider reference
   * while this call's send was in flight. Both sends went out, so TWO PAYMENTS
   * MAY EXIST for one job and a human must claw one back.
   *
   * Distinct from ALREADY_PAID on purpose: that one means "we refused before
   * sending anything" and is benign. This one means "we already sent, and so
   * did somebody else" — the opposite of benign, and it must not be swallowed
   * into the same bucket a caller is likely to treat as a no-op.
   *
   * Reachable when two admins choose DIFFERENT RAILS for the same earning: the
   * provider-side idempotency key is derived per rail from the earning id, so
   * Wise and PayPal will each honour it independently.
   */
  | "CONCURRENT_SEND_MISMATCH"
  /**
   * ⛔ D-2 — SENDING THIS WOULD PAY THE EDITOR MORE THAN THEY EARNED.
   *
   * Ripple pays an editor down TWO rails that share no key. This one stamps
   * `EditorEarning` rows. The other (`lib/editor/withdrawal.ts`) is the owner
   * PayPal'ing by hand and marking an `EditorWithdrawalRequest` SETTLED — which
   * touches NO earning row and structurally cannot (see that module's header:
   * the `EditorEarning_paid_requires_provenance` CHECK plus the UNIQUE partial
   * index on `payoutProviderId` mean one hand-made reference cannot stamp the N
   * earnings a withdrawal covers, and `payout-write-ownership.test.ts` reserves
   * the table to two modules anyway).
   *
   * So work the owner has ALREADY PAID FOR stays `RECORDED`, stays on the admin
   * "sendable" list, and this rail would happily pay it a second time. Since
   * neither side can be keyed to the other, the guard is a per-editor
   * CONSERVATION LAW instead:
   *
   *     Σ(PAID earnings) + Σ(committed withdrawals) + this amount  ≤  Σ(earned)
   *
   * A refusal here is not a bug report — it means a human has to decide WHICH
   * rail pays this editor, and cancel the other. The message says so.
   */
  | "WOULD_OVERPAY_EDITOR";

/** Why a FAILED earning could not be put back into the payable pool. */
export type EditorEarningReinstateRefusal =
  /** No such earning row. */
  | "EARNING_NOT_FOUND"
  /**
   * Not a FAILED row — PAID (un-paying a real send would re-arm a double
   * payment), already RECORDED (nothing to recover), FORFEITED (the editor lost
   * that money by design, owner 2026-08-15), or a concurrent caller got there
   * first and the CAS matched nothing.
   */
  | "NOT_REINSTATABLE";

export type EditorEarningReinstateResult =
  | { readonly ok: true; readonly amountCents: number }
  | {
      readonly ok: false;
      readonly refusal: EditorEarningReinstateRefusal;
      readonly error: string;
    };

export type EditorPayoutResult =
  | {
      readonly ok: true;
      readonly rail: EditorPayoutRail;
      readonly providerPayoutId: string;
      readonly amountCents: number;
    }
  | {
      readonly ok: false;
      readonly refusal: EditorPayoutRefusal;
      readonly error: string;
    };

/**
 * Send one RECORDED `EditorEarning` to its editor.
 *
 * NEVER THROWS — every outcome is a structured refusal, because an admin
 * surface has to be able to tell "we are switched off" from "the provider said
 * no" from "we already paid this", and an exception cannot.
 *
 * IDEMPOTENCY. A row that already carries `payoutProviderId` is refused
 * outright, and the DB holds a partial unique index on that column, so even two
 * concurrent callers cannot produce two payments for one job. The send itself is
 * additionally idempotent provider-side: both rails derive a deterministic
 * client reference from the id passed as `paymentId` (here, the earning id).
 *
 * @param env injected only so tests can drive the flag; production reads `process.env`.
 */
export async function sendEditorPayout(
  earningId: string,
  destination: EditorPayoutDestination,
  env: PayoutEnv = process.env,
): Promise<EditorPayoutResult> {
  // ═══ GATE 1 — THE FLAG. FIRST, BEFORE ANY READ. FAILS CLOSED. ═══════════
  // Absent ⇒ disabled. This is the opposite of lib/escrow/kill-switch.ts and
  // that asymmetry is intentional; see ./payout-flag.ts before changing it.
  if (!isEditorPayoutEnabled(env)) {
    return {
      ok: false,
      refusal: "PAYOUTS_DISABLED",
      error:
        editorPayoutDisabledReason(env) ??
        "Editor payouts are disabled.",
    };
  }

  const earning = await prisma.editorEarning.findUnique({
    where: { id: earningId },
    select: {
      id: true,
      // D-2: the overpay guard is per EDITOR, not per row, so the owning
      // editor has to come back with the row.
      editorUserId: true,
      amountCents: true,
      currency: true,
      status: true,
      payoutProviderId: true,
    },
  });
  if (!earning) {
    return {
      ok: false,
      refusal: "EARNING_NOT_FOUND",
      error: `No EditorEarning ${earningId}.`,
    };
  }

  // ═══ GATE 2 — NEVER PAY THE SAME JOB TWICE ══════════════════════════════
  if (earning.payoutProviderId || earning.status === "PAID") {
    return {
      ok: false,
      refusal: "ALREADY_PAID",
      error:
        `EditorEarning ${earningId} was already paid ` +
        `(provider ref ${earning.payoutProviderId ?? "unknown"}). Refusing to re-send.`,
    };
  }
  if (earning.status !== "RECORDED") {
    // A FAILED row is deliberately NOT auto-retried: something went wrong at a
    // provider with real money in play, and a human should look before we try
    // again. Clearing the status is that human's deliberate act.
    return {
      ok: false,
      refusal: "NOT_PAYABLE",
      error:
        `EditorEarning ${earningId} has status ${earning.status}; only RECORDED ` +
        `rows are payable. A FAILED row needs a human decision, not a retry loop.`,
    };
  }
  if (earning.amountCents <= 0) {
    return {
      ok: false,
      refusal: "INVALID_AMOUNT",
      error: `EditorEarning ${earningId} has a non-positive amount (${earning.amountCents}).`,
    };
  }

  // ═══ GATE 3 — D-2: DO NOT PAY WORK THE OTHER RAIL ALREADY PAID FOR ═══════
  // See the WOULD_OVERPAY_EDITOR docblock. A hand-settled withdrawal leaves
  // every earning underneath it RECORDED, so GATE 2's per-row checks cannot
  // see it. This is the only place the two rails are compared, and it is here
  // rather than in the admin route because THIS is the function money moves
  // through — a guard in the caller would leave every future caller exposed.
  const overpay = await assertWouldNotOverpay(
    earning.editorUserId,
    earning.amountCents,
  );
  if (overpay) return overpay;

  const result =
    destination.rail === "WISE"
      ? await sendViaWise(earning.id, earning.amountCents, destination)
      : await sendViaPayPal(earning.id, earning.amountCents, destination);

  if (!result.ok) {
    // ⚠️ ONLY a DEFINITIVE rejection marks the row FAILED. An UNRESOLVED send
    // (timeout / 5xx after the request left) must not be written either way:
    // FAILED would assert money did not move when it may have, and PAID would
    // assert it did. The row stays RECORDED and a human reconciles — the same
    // stance `isUnresolvedPayPalSend` exists to enforce on the escrow path.
    if (result.refusal === "PROVIDER_REJECTED") {
      // The CHECK constraint keeps provider columns NULL for a non-PAID row, so
      // this write cannot pretend money moved.
      await prisma.editorEarning.updateMany({
        where: { id: earningId, status: "RECORDED" },
        data: { status: "FAILED" },
      });
      createNotification({
        userId: earning.editorUserId,
        type: "EDITOR_PAYOUT_FAILED",
        title: "A payout to you did not go through",
        body:
          `Ripple tried to send $${formatCredits(earning.amountCents)} and the ` +
          `provider rejected it. Nothing left your balance. We'll try again after we look at it.`,
        linkUrl: "/editor/earnings",
        dedupeKey: `editor-payout-failed:${earningId}`,
      }).catch(() => undefined);
    }
    return result;
  }

  // Persist PAID + full provenance in ONE write. The DB CHECK
  // (`EditorEarning_paid_requires_provenance`) refuses a PAID row missing any
  // of the three columns, so a partial write is impossible rather than merely
  // discouraged. CAS on RECORDED so a concurrent caller cannot double-stamp.
  const stamped = await prisma.editorEarning.updateMany({
    where: { id: earningId, status: "RECORDED", payoutProviderId: null },
    data: {
      status: "PAID",
      payoutProviderId: result.providerPayoutId,
      payoutRail: result.rail,
      paidAt: new Date(),
    },
  });

  // ═══ THE CAS LOST. DO NOT REPORT SUCCESS FOR A WRITE THAT DID NOT HAPPEN ══
  // `count === 0` means another caller stamped this row between GATE 2 and
  // here. The old code discarded `count` and returned ok:true regardless — so
  // the losing caller told the admin "paid, ref X" while the row said ref Y,
  // and the surface showed a successful payment that this call never recorded.
  // On a money path that is the one thing this module must never do.
  if (stamped.count === 0) {
    const current = await prisma.editorEarning.findUnique({
      where: { id: earningId },
      select: { status: true, payoutProviderId: true, payoutRail: true },
    });

    // Same provider reference ⇒ this was OUR OWN send, deduplicated. Both rails
    // derive a deterministic client reference from the earning id, so a retry
    // (or a genuine race on the same rail) reaches the same transfer. Exactly
    // one payment exists and the stored provenance matches what we return, so
    // ok:true is the truth here rather than a convenient assumption.
    if (
      current?.status === "PAID" &&
      current.payoutProviderId === result.providerPayoutId
    ) {
      return result;
    }

    // DIFFERENT reference ⇒ two sends exist. This is reachable when two admins
    // pick DIFFERENT RAILS for the same earning: the provider-side idempotency
    // key is per-rail, so Wise and PayPal each accept it and Ripple pays twice.
    // Refuse loudly and name both references — a human must reconcile and claw
    // one back. Silence here is a double payment nobody is told about.
    return {
      ok: false,
      refusal: "CONCURRENT_SEND_MISMATCH",
      error:
        `EditorEarning ${earningId} was stamped by a concurrent caller as ` +
        `${current?.status ?? "unknown"} with provider ref ` +
        `${current?.payoutProviderId ?? "none"} (rail ${current?.payoutRail ?? "unknown"}), ` +
        `but THIS call already sent ${result.providerPayoutId} via ${result.rail}. ` +
        `TWO PAYMENTS MAY EXIST for one job. Reconcile both references with the ` +
        `providers before doing anything else; nothing was written by this call.`,
    };
  }

  return result;
}

/**
 * D-2 — the per-editor conservation check. Returns a refusal, or `null` when
 * the send is within what this editor is actually owed.
 *
 * THREE SUMS, ONE INEQUALITY:
 *   earned    every non-FORFEITED accrual. FORFEITED is excluded because the
 *             editor lost that money by design (owner 2026-08-15) — counting it
 *             would create headroom to pay for work nobody is owed for.
 *   paid      earnings this rail has already stamped PAID.
 *   committed REQUESTED|SETTLED withdrawal amounts. SETTLED is money that has
 *             LEFT. REQUESTED is money the withdrawal lane has already
 *             subtracted from the editor's balance and the owner may settle at
 *             any moment — paying it here first sets up the same double one
 *             step earlier, so both count. (Same pair the lane itself uses.)
 *
 * ⚠️ THIS IS NOT TRANSACTIONAL, AND IT DOES NOT NEED TO BE. It is the outer of
 * several layers: the per-row `payoutProviderId` UNIQUE index and the CAS on
 * `status: RECORDED` still make a genuine concurrent double-stamp impossible.
 * This layer catches the SLOW, HUMAN race — an owner who PayPal'd somebody last
 * Tuesday and an admin clicking Send today — which is the one that actually
 * happens and which no row-level constraint can see.
 */
async function assertWouldNotOverpay(
  editorUserId: string,
  amountCents: number,
): Promise<EditorPayoutResult | null> {
  const [earned, paid, committed] = await Promise.all([
    prisma.editorEarning.aggregate({
      where: { editorUserId, status: { not: "FORFEITED" } },
      _sum: { amountCents: true },
    }),
    prisma.editorEarning.aggregate({
      where: { editorUserId, status: "PAID" },
      _sum: { amountCents: true },
    }),
    prisma.editorWithdrawalRequest.aggregate({
      where: {
        editorUserId,
        status: { in: [...EDITOR_WITHDRAWAL_COMMITTED_STATUSES] },
      },
      _sum: { amountCents: true },
    }),
  ]);

  const earnedCents = earned._sum.amountCents ?? 0;
  const paidCents = paid._sum.amountCents ?? 0;
  const committedCents = committed._sum.amountCents ?? 0;
  const alreadyPartedWith = paidCents + committedCents;

  if (alreadyPartedWith + amountCents <= earnedCents) return null;

  return {
    ok: false,
    refusal: "WOULD_OVERPAY_EDITOR",
    error:
      `Refusing to send ${amountCents}c to editor ${editorUserId}: they have ` +
      `earned ${earnedCents}c in total, and ${alreadyPartedWith}c is already ` +
      `accounted for (${paidCents}c paid on this rail, ${committedCents}c in ` +
      `REQUESTED/SETTLED withdrawal requests). Sending this would pay them ` +
      `${alreadyPartedWith + amountCents}c for ${earnedCents}c of work. ` +
      `A SETTLED withdrawal means the owner already PayPal'd this by hand and ` +
      `the underlying earnings stay RECORDED, which is why this row still ` +
      `looks sendable. Decide which rail pays this editor: cancel the ` +
      `withdrawal request to free the balance, or leave this earning alone.`,
  };
}

/**
 * D-3 — PUT A `FAILED` EARNING BACK INTO THE PAYABLE POOL. Moves no money.
 *
 * `sendEditorPayout` marks a row FAILED when a provider DEFINITIVELY rejects
 * the send (a bad PayPal address, an unsupported Wise corridor — week-one
 * certainties once payouts are switched on). Before this, nothing anywhere
 * wrote `RECORDED` back, so the row fell out of BOTH surfaces at once: the
 * admin list filtered `RECORDED`, and `getEditorWithdrawalSummary` sums
 * `RECORDED`, so the editor's withdrawable balance silently dropped by an
 * amount they are still owed. The only way back was raw SQL against production.
 *
 * ⚠️ IT LIVES HERE BECAUSE IT HAS TO. `payout-write-ownership.test.ts` reserves
 * `EditorEarning` writes to the accrual path and this module; a recovery helper
 * anywhere else would be the second writer that guard exists to prevent.
 *
 * ⚠️ DELIBERATELY NOT GATED ON `EDITOR_PAYOUT_ENABLED`. This is bookkeeping,
 * not a send — it contacts no provider and moves no cash. Gating it would mean
 * the record of what Ripple OWES could only be repaired while the money rail is
 * armed, which is backwards. The flag still guards every actual payment.
 *
 * NEVER THROWS — same contract as `sendEditorPayout`, for the same reason: an
 * admin surface must be able to tell the refusals apart.
 */
export async function reinstateFailedEditorEarning(
  earningId: string,
): Promise<EditorEarningReinstateResult> {
  const earning = await prisma.editorEarning.findUnique({
    where: { id: earningId },
    select: { id: true, amountCents: true, status: true },
  });
  if (!earning) {
    return {
      ok: false,
      refusal: "EARNING_NOT_FOUND",
      error: `No EditorEarning ${earningId}.`,
    };
  }
  if (earning.status !== "FAILED") {
    return {
      ok: false,
      refusal: "NOT_REINSTATABLE",
      error:
        `EditorEarning ${earningId} has status ${earning.status}; only a FAILED ` +
        `row can be reinstated. PAID rows are never un-paid (that would re-arm a ` +
        `double payment), RECORDED rows are already payable, and FORFEITED work ` +
        `was deliberately lost.`,
    };
  }

  // CAS on FAILED. Only the status moves: a FAILED row never carried provider
  // columns (the DB CHECK keeps them NULL off PAID), so there is nothing to
  // clear and nothing to invent.
  const reinstated = await prisma.editorEarning.updateMany({
    where: { id: earningId, status: "FAILED" },
    data: { status: "RECORDED" },
  });
  if (reinstated.count === 0) {
    return {
      ok: false,
      refusal: "NOT_REINSTATABLE",
      error:
        `EditorEarning ${earningId} was no longer FAILED when the write ran — a ` +
        `concurrent caller reinstated or paid it. Nothing was changed.`,
    };
  }

  return { ok: true, amountCents: earning.amountCents };
}

async function sendViaWise(
  earningId: string,
  amountCents: number,
  destination: EditorPayoutDestination,
): Promise<EditorPayoutResult> {
  const credentials = getPlatformWiseCredentials();
  // Wise has no PLATFORM_WISE_MODE of its own; the environment actually
  // contacted is whatever the app-wide PAYMENT_MODE gate resolves. Reading it
  // through the shared helper means this cannot drift from what the escrow
  // disbursement router contacts with the same credentials.
  const live = getPlatformWiseEffectiveMode().effectiveMode === "live";
  if (!credentials.configured) {
    return {
      ok: false,
      refusal: "PLATFORM_CREDENTIALS_MISSING",
      error:
        "Ripple's own Wise credentials (PLATFORM_WISE_API_TOKEN / " +
        "PLATFORM_WISE_PROFILE_ID) are not configured on this service, so no " +
        "editor payout can be sent from the platform balance.",
    };
  }

  const sent = await sendWisePayoutWithCredentials(
    {
      token: credentials.value.apiToken,
      profileId: credentials.value.profileId,
      live,
    },
    {
      // The earning id IS the idempotency anchor: the rail derives a
      // deterministic customerTransactionId from it, so a retry after a
      // timeout re-uses the same transfer rather than creating a second.
      paymentId: earningId,
      recipientEmail: destination.email,
      recipientName: destination.name,
      // Wise takes major units. Cents are the stored truth; divide once, here.
      amount: amountCents / 100,
      currency: "USD",
      reference: `Ripple editor job ${earningId}`,
    },
  );

  if (!sent.ok || sent.transferId === undefined) {
    // Wise creates the transfer and funds it in two calls, so "AMBIGUOUS"
    // funding means a transfer EXISTS and may have been funded. Same rule as
    // PayPal's unresolved case: write nothing, let a human reconcile.
    if (sent.fundingOutcome === "AMBIGUOUS") {
      return {
        ok: false,
        refusal: "PROVIDER_UNRESOLVED",
        error:
          `Wise editor payout for ${earningId} has an INDETERMINATE funding ` +
          `outcome (${sent.error ?? "no error detail"}). The money may or may ` +
          `not have moved. The earning was left RECORDED. Reconcile against ` +
          `Wise before re-sending.`,
      };
    }
    return {
      ok: false,
      refusal: "PROVIDER_REJECTED",
      error: `Wise refused the editor payout: ${sent.error ?? "unknown error"}`,
    };
  }
  return {
    ok: true,
    rail: "WISE",
    providerPayoutId: String(sent.transferId),
    amountCents,
  };
}

async function sendViaPayPal(
  earningId: string,
  amountCents: number,
  destination: EditorPayoutDestination,
): Promise<EditorPayoutResult> {
  const credentials = getPlatformPayPalCredentials();
  if (!credentials.configured) {
    return {
      ok: false,
      refusal: "PLATFORM_CREDENTIALS_MISSING",
      error:
        "Ripple's own PayPal credentials (PLATFORM_PAYPAL_CLIENT_ID / " +
        "PLATFORM_PAYPAL_CLIENT_SECRET) are not configured on this service, so " +
        "no editor payout can be sent from the platform balance.",
    };
  }

  const sent = await sendPayPalPayoutWithCredentials(
    {
      clientId: credentials.value.clientId,
      clientSecret: credentials.value.clientSecret,
      live: credentials.value.mode === "live",
    },
    {
      paymentId: earningId,
      recipientEmail: destination.email,
      amount: amountCents / 100,
      currency: "USD",
      note: `Ripple editor job ${earningId}`,
    },
  );

  if (!sent.ok || !sent.payoutBatchId) {
    if (isUnresolvedPayPalSend(sent.sendOutcome)) {
      return {
        ok: false,
        refusal: "PROVIDER_UNRESOLVED",
        error:
          `PayPal editor payout for ${earningId} has an INDETERMINATE outcome ` +
          `(${sent.error ?? "no error detail"}). The money may or may not have ` +
          `moved. The earning was left RECORDED. Reconcile against PayPal ` +
          `before re-sending.`,
      };
    }
    return {
      ok: false,
      refusal: "PROVIDER_REJECTED",
      error: `PayPal refused the editor payout: ${sent.error ?? "unknown error"}`,
    };
  }
  return {
    ok: true,
    rail: "PAYPAL",
    providerPayoutId: sent.payoutBatchId,
    amountCents,
  };
}
