/**
 * Wise batch-payout orchestration (worker-side).
 *
 * Runs when a WISE-routed pay cycle CLOSES: pays every Wise-eligible creator in the
 * cycle from the brand's OWN Wise balance in one pass. Reuses the SAME primitives as
 * the manual "Pay Now" lane (sendWisePayout — idempotent via a deterministic
 * customerTransactionId; the exact status-based atomic claim), so the two lanes can
 * never double-pay a row.
 *
 * Invariants:
 *  - ALL-OR-NOTHING pre-flight: if the brand's available USD balance can't cover the
 *    whole Wise-eligible total, send NOTHING and alert the brand to top up — never
 *    half-drain a cycle.
 *  - SKIP, don't fail: a creator whose method isn't WISE / has no wiseEmail is left
 *    PENDING for the manual lane (mirrors Connect's INELIGIBLE), never errored.
 *  - PER-CREATOR ISOLATION: one creator's failure (FAILED + brand notification) must
 *    never abort the rest of the batch.
 *  - MANDATORY providerPayoutId persist: the transferId is saved on every SENT row —
 *    the Wise webhook joins reconciliation on it, so an unsaved id = a stuck row.
 *
 * Never imported into the Next.js app — the worker owns it (the close path enqueues
 * via the leaf `wise-batch-queue` module instead).
 */
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";
import {
  sendWisePayout,
  getWiseAvailableBalance,
  type WiseProviderEnvironment,
} from "@/lib/payout/wise-payouts";
import { WISE_PAYMENT_PROVIDER } from "@/lib/payout/wise-batch-queue";
import {
  parseWiseEmail,
  parseWisePayoutCurrency,
} from "@/lib/payout/wise-eligibility";
import { acquirePayCycleBoundaryLock } from "@/lib/pay-cycle-boundary-lock";
import {
  acquireBatchSpendReservation,
  commitReservation,
  releaseReservation,
} from "@/lib/payout/wise-spend-reservation";
import { createNotification } from "@/lib/notification-service";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import {
  getWiseAutoBatchEnabled,
  getWiseAllSendsEnabled,
} from "@/lib/site-settings";
import {
  assertPayoutLaunchAllowed,
  PayoutLaunchBlockedError,
} from "@/lib/payout/launch-gate";

interface EligiblePayout {
  paymentId: string;
  creatorId: string;
  amount: number;
  wiseEmail: string;
  recipientName: string;
  /**
   * The creator's chosen DELIVERY currency, or undefined when they chose none
   * (the norm) — undefined resolves to USD along the legacy send path. Never
   * affects eligibility or the all-or-nothing balance pre-flight: `amount` is
   * the USD we debit, which is the obligation regardless of what is delivered.
   */
  targetCurrency?: string;
}

/**
 * Resolve which of the cycle's batch rows are Wise-payable right now. Rows that are
 * detached, self-payments, non-WISE, or missing a wiseEmail are SKIPPED (left
 * PENDING for the manual lane) rather than errored.
 */
async function resolveEligiblePayouts(
  brandId: string,
  payCycleId: string,
): Promise<EligiblePayout[]> {
  const rows = await prisma.payment.findMany({
    where: {
      payCycleId,
      status: { in: ["PENDING", "APPROVED"] },
      // Fix-round P (F-P5): the batch owns EXACTLY the rows flagged Wise-eligible AT CLOSE
      // (the IMMUTABLE, close-time-stamped frozen set) — NOT rows that merely carry a
      // MUTABLE provider=WISE now. `provider` can be re-stamped WISE after close (a manual
      // Wise Pay-Now attempt, or a FAILED→PENDING recovery PATCH that keeps provider=WISE),
      // so gating on it let a row that was NOT eligible at close be swept into the automatic
      // batch retry. wiseEligibleAtClose is stamped ONCE in the close tx and never mutated
      // by any lane change, so a post-close manual attempt can never enter the batch.
      // provider=WISE is kept as a co-filter so the mutual-exclusion claim (a concurrent
      // manual Pay-Now that already took provider=WISE) still races on the same predicate;
      // the method/wiseEmail re-check below can only SHRINK this set, never grow it.
      provider: WISE_PAYMENT_PROVIDER,
      wiseEligibleAtClose: true,
    },
    include: { creator: { select: { id: true, name: true, email: true } } },
  });

  const eligible: EligiblePayout[] = [];
  for (const row of rows) {
    // Detached row (creator deleted → creatorId SET NULL): can't pay, leave as-is.
    if (!row.creatorId || !row.creator) continue;
    // Self-payment leak guard (org paying its own owner): never move money.
    if (row.brandId && row.creatorId === row.brandId) continue;

    const info = await prisma.creatorPayoutInfo.findUnique({
      where: { creatorId_brandId: { creatorId: row.creatorId, brandId } },
    });
    if (!info || info.method !== "WISE") continue; // manual lane / not Wise → skip
    const wiseEmail = parseWiseEmail(info.details);
    if (!wiseEmail) continue; // no Wise email → skip (manual lane flags it)

    eligible.push({
      paymentId: row.id,
      creatorId: row.creatorId,
      amount: toNum(row.amount),
      wiseEmail,
      recipientName: row.creator.name?.trim() || row.creator.email || "Creator",
      // Read from the SAME decrypted blob as the email. A creator who never
      // chose a currency yields undefined here and is paid exactly as before.
      targetCurrency: parseWisePayoutCurrency(info.details),
    });
  }
  return eligible;
}

/**
 * Outcome of a single row send, used by the batch to finalize the spend reservation:
 *  - "sent"      — funding COMPLETED (money moved).
 *  - "in-flight" — a transfer was created but funding is unconfirmed (AMBIGUOUS, or the
 *                  emergency stop halted before fund): money MAY have moved → the
 *                  reservation is committed, the row is left SENT for reconciliation.
 *  - "failed"    — no money moved (definitive REJECTED, or a pre-fund/create failure).
 *  - "skipped"   — the atomic claim was lost (already SENT by a peer / prior run).
 */
type PayOutcome = "sent" | "in-flight" | "failed" | "skipped";

/** Pays one creator with full failure isolation. Never throws. */
async function payOneCreator(
  brandId: string,
  e: EligiblePayout,
  campaignId: string | null,
): Promise<PayOutcome> {
  // Atomic claim — flip PENDING/APPROVED → SENT only if still unclaimed. Identical
  // predicate to the manual Wise Pay-Now route, so a concurrent manual click and the
  // batch race on the SAME row and exactly one wins (the loser's updateMany matches
  // 0). A re-run of the job also matches 0 on already-SENT rows → no double send.
  //
  // Codex F5(b): take the campaign boundary lock FIRST — same as the manual Wise
  // lane (app/api/brand/payments/[id]/payout/wise/route.ts) — so this PENDING→SENT
  // settle serializes against a capture-extend / auto-create on the same campaign
  // and can't slip between the capture's settled-count read and its boundary write.
  // Released at COMMIT/ROLLBACK.
  const claim = await prisma.$transaction(async (tx) => {
    if (campaignId) {
      await acquirePayCycleBoundaryLock(tx, campaignId);
    }
    return tx.payment.updateMany({
      where: {
        id: e.paymentId,
        brandId,
        status: { in: ["PENDING", "APPROVED"] },
        // K-3 (codex finding 1, F-I2): claim ONLY rows still stamped provider=WISE — the
        // FROZEN set the batch resolved. Dropping the `OR provider:null` closes the race
        // where a row un-stamped to null between resolve and claim (a creator who left Wise,
        // or the G1 un-stamp of a sibling) could still be claimed and paid. The batch owns
        // exactly the rows it resolved as WISE; a null row belongs to its own lane.
        provider: WISE_PAYMENT_PROVIDER,
        // Fix-round P (F-P5): re-affirm the IMMUTABLE close-time gate in the atomic claim
        // too — a row provider=WISE but NOT wiseEligibleAtClose (a post-close manual attempt
        // that was PATCHed back to PENDING) can never be claimed by the batch.
        wiseEligibleAtClose: true,
      },
      data: { status: "SENT", provider: WISE_PAYMENT_PROVIDER, sentAt: new Date() },
    });
  });
  if (claim.count === 0) return "skipped"; // already claimed by the manual lane or a prior run

  const result = await sendWisePayout(
    brandId,
    {
      paymentId: e.paymentId,
      recipientEmail: e.wiseEmail,
      recipientName: e.recipientName,
      amount: e.amount,
      currency: "USD",
      // What the creator RECEIVES. Undefined (no choice made) ⇒ USD ⇒ the exact
      // legacy request sequence. `amount`/`currency` — what we DEBIT, and what
      // the reservation and the all-or-nothing pre-flight are denominated in —
      // stay USD unconditionally.
      targetCurrency: e.targetCurrency,
    },
    {
      // Codex F3(a): persist providerPayoutId the INSTANT the transfer is created,
      // BEFORE funding — shrinks the create→fund window in which a worker kill would
      // otherwise leave a SENT/null-id row invisible to every reconciler. Spec 3.5:
      // stamp the IMMUTABLE providerEnvironment + bound currency at create time too, so
      // a sandbox result can never flip a live obligation and reconciliation polls by env.
      onTransferCreated: async (transferId, environment) => {
        const idStr = String(transferId);
        await prisma.$transaction(async (db) => {
          await db.payment.update({
            where: { id: e.paymentId },
            data: { providerPayoutId: idStr, providerEnvironment: environment },
          });
          await db.paymentTransaction.upsert({
            where: { paymentId: e.paymentId },
            create: {
              paymentId: e.paymentId,
              provider: WISE_PAYMENT_PROVIDER,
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
      },
      // Spec 3.1/§5: the FINAL emergency-stop gate re-checked FRESH immediately before
      // funding. OFF (or a throwing read) → funding is skipped; the created transfer's id
      // is already persisted, so the row is left SENT for reconciliation.
      beforeFund: () => getWiseAllSendsEnabled({ fresh: true }),
    },
  );

  // Environment stamped by the send (present on every post-integration outcome); null
  // only on the pre-integration guards, which never created a transfer.
  const sendEnvironment: WiseProviderEnvironment | null =
    result.providerEnvironment ?? null;

  if (!result.ok) {
    const failureReason = result.error ?? "Unknown Wise error";

    // Spec 3.1/§5: the emergency stop flipped OFF between transfer-create and fund, so
    // funding was DELIBERATELY skipped. The transfer WAS created and its id persisted by
    // the pre-fund hook, so LEAVE the row SENT (as claimed) for reconciliation — never
    // FAILED (a live transfer exists), never a creator "on the way" notice (unfunded).
    if (result.haltedBeforeFund && result.transferId != null) {
      const transferIdStr = String(result.transferId);
      await prisma.$transaction(async (db) => {
        await db.payment.update({
          where: { id: e.paymentId },
          data: {
            providerPayoutId: transferIdStr,
            ...(sendEnvironment ? { providerEnvironment: sendEnvironment } : {}),
          },
        });
        await db.paymentTransaction.upsert({
          where: { paymentId: e.paymentId },
          create: {
            paymentId: e.paymentId,
            provider: WISE_PAYMENT_PROVIDER,
            providerPayoutId: transferIdStr,
            providerStatus: "HALTED_BEFORE_FUND",
            providerEnvironment: sendEnvironment,
            currency: "USD",
            responsePayload: { error: failureReason } as unknown as object,
          },
          update: {
            providerPayoutId: transferIdStr,
            providerStatus: "HALTED_BEFORE_FUND",
            providerEnvironment: sendEnvironment,
            currency: "USD",
            responsePayload: { error: failureReason } as unknown as object,
          },
        });
      });
      await recordAlert({
        severity: "WARN",
        source: ALERT_SOURCES.WISE_BATCH_PAYOUTS,
        code: ALERT_CODES.WISE_BATCH_KILLED_BY_SWITCH,
        message: `Payment ${e.paymentId}: the Wise emergency stop (wiseAllSendsEnabled) flipped OFF between transfer ${transferIdStr} being created and funding, so funding was skipped. The transfer exists at Wise UNFUNDED and the row is LEFT SENT for reconciliation — fund/re-drive or cancel it in Wise; do NOT blind-retry (the id is live). No creator notification sent (money unconfirmed).`,
        entityType: "payment",
        entityId: e.paymentId,
        context: {
          paymentId: e.paymentId,
          brandId,
          transferId: result.transferId,
          haltedBeforeFund: true,
        },
      });
      return "in-flight";
    }

    // Codex G3(F4): a Wise transfer was CREATED but its funding outcome is
    // INDETERMINATE (a network error/timeout/5xx after create). We do NOT know
    // whether Wise moved the money, so we must NOT guess FAILED. The row is already
    // SENT (the claim set it) with the transferId persisted by the pre-fund
    // onTransferCreated hook — LEAVE it SENT. Alert-only; never notify the creator
    // (unconfirmed).
    //
    // The hourly track sweep (lib/payout/wise-reconcile.ts, wired at worker/index.ts's
    // "track-payouts" tick) polls the row and settles it once Wise reaches a terminal
    // state. It CANNOT resolve a transfer that was never funded — Wise reports that as
    // `incoming_payment_waiting`, which maps back to non-terminal SENT forever — so the
    // sweep's stuck alert fires past the 6h threshold and an operator reconciles by
    // hand. Meanwhile the row reads PROCESSING to the brand and stays in total owed
    // (lib/payout-status.ts, via the FUNDING_INDETERMINATE marker below).
    if (result.fundingOutcome === "AMBIGUOUS" && result.transferId != null) {
      const transferIdStr = String(result.transferId);
      await prisma.$transaction(async (db) => {
        // Defensive id persist (the hook already did this); NEVER touch status.
        await db.payment.update({
          where: { id: e.paymentId },
          data: {
            providerPayoutId: transferIdStr,
            ...(sendEnvironment ? { providerEnvironment: sendEnvironment } : {}),
          },
        });
        await db.paymentTransaction.upsert({
          where: { paymentId: e.paymentId },
          create: {
            paymentId: e.paymentId,
            provider: WISE_PAYMENT_PROVIDER,
            providerPayoutId: transferIdStr,
            providerStatus: "FUNDING_INDETERMINATE",
            providerEnvironment: sendEnvironment,
            currency: "USD",
            responsePayload: { error: failureReason } as unknown as object,
          },
          update: {
            providerPayoutId: transferIdStr,
            providerStatus: "FUNDING_INDETERMINATE",
            providerEnvironment: sendEnvironment,
            currency: "USD",
            responsePayload: { error: failureReason } as unknown as object,
          },
        });
      });
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.WISE_BATCH_PAYOUTS,
        code: ALERT_CODES.WISE_FUND_INDETERMINATE,
        message: `Payment ${e.paymentId}: Wise funding outcome INDETERMINATE (${failureReason}) after transfer ${transferIdStr} was created. Left SENT (never guessed FAILED) — the hourly track sweep settles it if Wise reaches a terminal state. If the transfer was never funded Wise reports it non-terminal indefinitely and the sweep CANNOT resolve it: MANUAL RECONCILIATION REQUIRED — check transfer ${transferIdStr} in Wise and fund or cancel it. No creator notification sent (money unconfirmed).`,
        entityType: "payment",
        entityId: e.paymentId,
        context: {
          paymentId: e.paymentId,
          brandId,
          transferId: result.transferId,
        },
      });
      return "in-flight";
    }

    // Definitive REJECTED (money did NOT move), OR a transfer-CREATE failure /
    // no-id ambiguous → FAILED. A create-failure (no transferId) is legitimately
    // retryable; a REJECTED funding leaves a created-but-unfunded transfer at Wise
    // (providerPayoutId set) that ops must reconcile — the payments UI disables the
    // retry with a "reached Wise" reason on FAILED+id (Codex G3(d)).
    await prisma.$transaction(async (db) => {
      await db.payment.update({
        where: { id: e.paymentId },
        // P-6: when a transferId exists the transfer REACHED Wise — a DEFINITIVE funding
        // rejection, or an onTransferCreated-persist throw that returns { ok:false, transferId }
        // with no fundingOutcome and falls through to here. Persist the id onto the Payment row
        // TOO (not only the PaymentTransaction below): payoutRowDisabledReason reads
        // Payment.providerPayoutId, so without this a FAILED row whose transfer is live at Wise
        // reads null and the brand is OFFERED a retry that would DOUBLE-SEND. A genuine pre-create
        // failure has no transferId → left null → still safely retryable. Kept in lock-step with
        // the sibling PaymentTransaction id (same truthiness) so the two never disagree.
        data: {
          status: "FAILED",
          provider: WISE_PAYMENT_PROVIDER,
          failureReason,
          ...(result.transferId
            ? {
                providerPayoutId: String(result.transferId),
                ...(sendEnvironment ? { providerEnvironment: sendEnvironment } : {}),
              }
            : {}),
        },
      });
      await db.paymentTransaction.upsert({
        where: { paymentId: e.paymentId },
        create: {
          paymentId: e.paymentId,
          provider: WISE_PAYMENT_PROVIDER,
          providerPayoutId: result.transferId ? String(result.transferId) : null,
          providerStatus: "FAILED",
          providerEnvironment: sendEnvironment,
          currency: "USD",
          responsePayload: { error: failureReason } as unknown as object,
        },
        update: {
          providerPayoutId: result.transferId ? String(result.transferId) : null,
          providerStatus: "FAILED",
          providerEnvironment: sendEnvironment,
          currency: "USD",
          responsePayload: { error: failureReason } as unknown as object,
        },
      });
    });

    // Codex G3(F4): a DEFINITIVE funding rejection gets its own ops alert carrying
    // the Wise errorCode + transferId (distinct from an indeterminate outcome).
    if (result.fundingOutcome === "REJECTED") {
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.WISE_BATCH_PAYOUTS,
        code: ALERT_CODES.WISE_FUND_REJECTED,
        message: `Payment ${e.paymentId}: Wise DEFINITIVELY rejected funding (${failureReason}${result.errorCode ? `, errorCode ${result.errorCode}` : ""})${result.transferId != null ? ` for transfer ${result.transferId}` : ""}. Marked FAILED; no money moved.`,
        entityType: "payment",
        entityId: e.paymentId,
        context: {
          paymentId: e.paymentId,
          brandId,
          transferId: result.transferId ?? null,
          errorCode: result.errorCode ?? null,
        },
      });
    }

    await createNotification({
      userId: brandId,
      type: "PAYMENT_FAILED",
      title: "Wise payout failed",
      body: `A creator payout in this cycle could not be sent: ${failureReason}`,
      // The list, not `/brand/payments/${e.paymentId}` — there is no per-payment
      // page (`app/brand/payments/[id]` has never existed), so the deep link
      // this used to build 404'd. The row is on the list.
      linkUrl: "/brand/payments",
    });
    return "failed";
  }

  // MANDATORY: persist providerPayoutId = transferId. The Wise webhook joins
  // reconciliation on it — an unsaved id leaves the row permanently stuck SENT. Spec 3.5:
  // stamp the IMMUTABLE providerEnvironment + bound currency (USD) so a sandbox result
  // can never flip a live obligation and reconciliation polls by the right env.
  const transferIdStr = result.transferId != null ? String(result.transferId) : null;
  await prisma.$transaction(async (db) => {
    await db.payment.update({
      where: { id: e.paymentId },
      data: {
        providerPayoutId: transferIdStr,
        failureReason: null,
        ...(sendEnvironment ? { providerEnvironment: sendEnvironment } : {}),
      },
    });
    await db.paymentTransaction.upsert({
      where: { paymentId: e.paymentId },
      create: {
        paymentId: e.paymentId,
        provider: WISE_PAYMENT_PROVIDER,
        providerPayoutId: transferIdStr,
        providerStatus: "SENT",
        providerEnvironment: sendEnvironment,
        currency: "USD",
        responsePayload: {
          transferId: result.transferId,
          quoteId: result.quoteId,
          recipientId: result.recipientId,
        } as unknown as object,
      },
      update: {
        providerPayoutId: transferIdStr,
        providerStatus: "SENT",
        providerEnvironment: sendEnvironment,
        currency: "USD",
        responsePayload: {
          transferId: result.transferId,
          quoteId: result.quoteId,
          recipientId: result.recipientId,
        } as unknown as object,
      },
    });
  });
  await createNotification({
    userId: e.creatorId,
    type: "PAYMENT_SENT",
    title: "Your payout is on the way!",
    body: `$${e.amount.toFixed(2)} USD has been sent to your Wise account.`,
    linkUrl: "/finances",
  });
  return "sent";
}

/**
 * Main batch job: pay every Wise-eligible creator of a freshly CLOSED WISE-routed
 * cycle from the brand's Wise balance. Enqueued post-commit by closePayCycle.
 */
export async function runWiseBatchPayout(args: {
  payCycleId: string;
}): Promise<void> {
  const { payCycleId } = args;

  const cycle = await prisma.payCycle.findUnique({
    where: { id: payCycleId },
    select: {
      id: true,
      brandId: true,
      status: true,
      campaignId: true,
      // K-2 (codex finding 2, F-I3): the DURABLE route the cycle was CLOSED as. The
      // execution boundary must fail closed on anything but WISE_BATCH (see gate below).
      payoutRoute: true,
    },
  });
  // Cycle deleted between enqueue and run — nothing to do.
  if (!cycle) return;
  const { brandId, campaignId } = cycle;

  // Codex G8(a)(F14): the cycle is SELECTED but its status was never checked. Only a
  // CLOSED cycle is payable by the batch — a stale/mis-enqueued job for a still-OPEN
  // (or reopened) cycle must send NOTHING.
  if (cycle.status !== "CLOSED") {
    console.warn(
      `[wise-batch] cycle ${payCycleId} is ${cycle.status}, not CLOSED — skipping batch`,
    );
    return;
  }

  // K-2 (codex finding 2, F-I3): FAIL CLOSED on the durable route at the irreversible
  // EXECUTION boundary — BEFORE eligibility resolution, the G1 un-stamp, the balance
  // pre-flight, any claim, or any Wise call. The retry ENDPOINT already gates on
  // payoutRoute === 'WISE_BATCH', but a stale/pre-deployment BullMQ job, or any
  // mis-enqueued job for a legacy NULL/CONNECT/LEGACY_MANUAL cycle that happens to be
  // CLOSED, bypasses that endpoint entirely and would otherwise pay provider=WISE rows.
  // NULL and every non-WISE_BATCH value fail closed (a cycle closed before payoutRoute
  // existed is NULL and is NOT a Wise batch). Alert + return; move no money.
  //
  // Per-creator rails: a MIXED cycle's Wise LANE is a legitimate batch — its rows
  // are scoped exactly as a pure WISE_BATCH cycle's (provider=WISE +
  // wiseEligibleAtClose, stamped only on the frozen Wise-lane eligible set in the
  // close tx), so the batch pays only that lane. Every OTHER value (CONNECT /
  // LEGACY_MANUAL / NULL) still fails closed.
  if (cycle.payoutRoute !== "WISE_BATCH" && cycle.payoutRoute !== "MIXED") {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.WISE_BATCH_PAYOUTS,
      code: ALERT_CODES.WISE_BATCH_KILLED_BY_SWITCH,
      message: `Wise batch for cycle ${payCycleId} was REFUSED at the execution boundary: its durable payoutRoute is ${cycle.payoutRoute ?? "NULL"}, not WISE_BATCH. A stale/mis-enqueued job (e.g. a pre-deployment BullMQ retry, or a legacy NULL/CONNECT cycle) must never pay provider=WISE rows. Nothing was sent — if this cycle should pay via Wise, close it as a WISE_BATCH route; otherwise pay its creators via their configured lane.`,
      entityType: "payCycle",
      entityId: payCycleId,
      context: { payCycleId, brandId, payoutRoute: cycle.payoutRoute ?? null },
    });
    return;
  }

  const eligible = await resolveEligiblePayouts(brandId, payCycleId);
  const eligibleIds = eligible.map((e) => e.paymentId);

  // Codex G1(F1): UN-STAMP the ineligible sentinel-stamped rows. closePayCycle
  // pessimistically stamps provider=WISE on EVERY PENDING/APPROVED row of a
  // WISE_BATCH-routed cycle; resolveEligiblePayouts then SKIPS non-WISE / no-email
  // creators WITHOUT reverting them — leaving those rows provider=WISE, which the
  // PayPal Pay-Now guard (provider !== PAYPAL → 400) and the Wise Pay-Now guard
  // (method !== WISE) BOTH reject, making them permanently unpayable. Revert them to
  // provider=null (a guarded, CAS-style updateMany — never a per-row update; mirrors
  // the Connect lane's lockEligiblePaymentRows unlock) so each creator's OWN lane
  // (PayPal / manual) can pay them. Runs even when the batch later aborts for
  // insufficient balance / a flipped kill switch — the revert must happen regardless.
  //
  // Fix-round P (F-P5): scope the un-stamp to the close-stamped set (wiseEligibleAtClose)
  // so it reverts ONLY rows the close pessimistically stamped that turned out ineligible at
  // batch time (a creator who left Wise since close). A row provider=WISE but NOT
  // wiseEligibleAtClose is a POST-CLOSE manual Wise attempt — never the batch's to touch, so
  // it is left alone (its own manual lane owns it). wiseEligibleAtClose itself is immutable
  // and untouched; reverting provider→null still excludes the row from the batch (resolve
  // requires provider=WISE) while freeing its own lane.
  await prisma.payment.updateMany({
    where: {
      payCycleId,
      provider: WISE_PAYMENT_PROVIDER,
      wiseEligibleAtClose: true,
      status: { in: ["PENDING", "APPROVED"] },
      id: { notIn: eligibleIds },
    },
    data: { provider: null },
  });

  if (eligible.length === 0) return; // only skipped/detached rows (now reverted)

  // C2 (spec 3.1 / launch-gate.ts): FRESH launch-gate recheck at the execution boundary.
  // The Wise allowlist is an OPTIONAL restriction (owner decision 2026-07-22): an EMPTY
  // allowlist clears EVERY brand, so this recheck only refuses when a NON-EMPTY allowlist
  // EXCLUDES the brand (it was cleared when the cycle stamped WISE_BATCH, then a restriction
  // that omits it was added). Such a brand must send NOTHING now — matching the documented
  // "runWiseBatchPayout consults the allowlist / refuses batch" contract. Halt like the
  // auto-batch kill switch below: leave the eligible rows provider=WISE PENDING (recoverable
  // via the operator retry once re-allowlisted), record ONE alert, return. The G1 un-stamp
  // above already reverted ineligible rows regardless.
  try {
    await assertPayoutLaunchAllowed(brandId, "WISE");
  } catch (err) {
    if (err instanceof PayoutLaunchBlockedError) {
      await recordAlert({
        severity: "WARN",
        source: ALERT_SOURCES.WISE_BATCH_PAYOUTS,
        code: ALERT_CODES.WISE_BATCH_KILLED_BY_SWITCH,
        message: `Wise batch for cycle ${payCycleId} was REFUSED: brand ${brandId} is NOT in the Wise launch allowlist (${err.reason}). ${eligible.length} eligible creator row(s) were left provider=WISE PENDING — nothing was sent. Add the brand back to the launch allowlist and use the cycle's "retry Wise batch" action, or pay these creators via the manual Wise lane.`,
        entityType: "payCycle",
        entityId: payCycleId,
        context: { payCycleId, brandId, eligibleCount: eligible.length, reason: err.reason },
      });
      return;
    }
    throw err;
  }

  // Codex G2(F7) + spec 3.1: FRESH AUTOMATIC-lane kill-switch recheck (the batch was
  // queued at close; the admin may have flipped `wiseAutoBatchEnabled` OFF since). This
  // gates the automatic batch lane only; the per-send emergency stop (`wiseAllSendsEnabled`)
  // is re-read below as the FINAL gate before every transfer create + fund. When OFF: send
  // NOTHING, leave the eligible rows provider=WISE PENDING (recoverable via the operator
  // retry endpoint once turned back on), record ONE alert, and return. The G1 un-stamp
  // above already ran, so ineligible rows revert regardless of the switch.
  if (!(await getWiseAutoBatchEnabled({ fresh: true }))) {
    await recordAlert({
      severity: "WARN",
      source: ALERT_SOURCES.WISE_BATCH_PAYOUTS,
      code: ALERT_CODES.WISE_BATCH_KILLED_BY_SWITCH,
      message: `Wise batch for cycle ${payCycleId} was HALTED: the automatic Wise batch kill switch (wiseAutoBatchEnabled) is OFF. ${eligible.length} eligible creator row(s) were left provider=WISE PENDING — nothing was sent. Turn the switch back on and use the cycle's "retry Wise batch" action, or pay these creators via the manual Wise lane.`,
      entityType: "payCycle",
      entityId: payCycleId,
      context: { payCycleId, brandId, eligibleCount: eligible.length },
    });
    return;
  }

  // Codex G8(b)(F14): sum + compare in INTEGER CENTS, never floats — a float reduce
  // vs a float balance compare can produce a false "insufficient" at cent boundaries.
  const eligibleTotalCents = eligible.reduce(
    (sum, e) => sum + Math.round(e.amount * 100),
    0,
  );
  const eligibleTotalUsd = eligibleTotalCents / 100;

  // ── ALL-OR-NOTHING BALANCE PRE-FLIGHT + DURABLE RESERVATION (spec 3.3, G5) ──
  // Preflight the AVAILABLE USD balance OUTSIDE any lock (never pin a DB connection across
  // the Wise HTTP call), then reserve the WHOLE batch under the per-brand advisory lock.
  // The reservation compares the balance against every OTHER active reservation for the
  // brand, so two cycles — or a manual Pay Now racing this batch — can never both pass ONE
  // balance snapshot and half-drain the brand (the G5 partial-cycle race). Unknown balance
  // fails CLOSED. On decline: send NOTHING, alert the brand, leave rows PENDING
  // (retry-eligible); no reservation is created, so there is no hold to release.
  const balance = await getWiseAvailableBalance(brandId, "USD");
  const availableBalanceCents = balance.ok
    ? Math.round(balance.availableUsd * 100)
    : null;

  const reservation = await acquireBatchSpendReservation({
    brandId,
    payCycleId,
    amountCents: eligibleTotalCents,
    availableBalanceCents,
  });

  if (!reservation.ok) {
    // Send NOTHING; leave every eligible row PENDING; alert the brand. Insufficient AND
    // unknown balance both land here (unknown fails closed). Codex G4(F2): the copy points
    // to the retry action, never "re-close" (impossible — close 400s a non-OPEN cycle).
    await createNotification({
      userId: brandId,
      type: "PAYMENT_FAILED",
      title: "Top up your Wise balance",
      body: balance.ok
        ? `Your available Wise balance ($${balance.availableUsd.toFixed(2)}) is short of the $${eligibleTotalUsd.toFixed(2)} needed to pay this cycle's creators. No one was paid. Top up your Wise balance, then use "Retry Wise payout" on this cycle, or pay them manually.`
        : `We couldn't confirm your Wise balance, so no creators were paid for this cycle. Check your Wise connection, then use "Retry Wise payout" on this cycle, or pay them manually.`,
      linkUrl: `/brand/payments`,
    });
    return;
  }

  // ── Reserved: pay each eligible creator with per-creator failure isolation ──
  // Track whether any money was (or may have been) moved so the reservation is finalized
  // correctly: a COMMITTED reservation holds the brand's balance until reconciliation
  // confirms the debit; an unused one (nothing sent) is RELEASED immediately.
  let sentOrInFlight = 0;
  for (const e of eligible) {
    // Spec 3.1/§5: the FINAL emergency stop (`wiseAllSendsEnabled`), read FRESH, is the
    // gate BEFORE this row is claimed + its transfer created. On OFF: STOP before the next
    // row claim — the remaining eligible rows stay provider=WISE PENDING (recoverable via
    // the cycle's retry action). Entity-scoped per cycle → the alert dedupes across ticks.
    // (payOneCreator re-checks the SAME gate a second time immediately before funding.)
    if (!(await getWiseAllSendsEnabled({ fresh: true }))) {
      await recordAlert({
        severity: "WARN",
        source: ALERT_SOURCES.WISE_BATCH_PAYOUTS,
        code: ALERT_CODES.WISE_BATCH_KILLED_BY_SWITCH,
        message: `Wise batch for cycle ${payCycleId} was HALTED before the next send: the Wise emergency stop (wiseAllSendsEnabled) is OFF. Creators not yet sent were left provider=WISE PENDING — turn the switch back on and use the cycle's "retry Wise batch" action, or pay them via the manual Wise lane.`,
        entityType: "payCycle",
        entityId: payCycleId,
        context: { payCycleId, brandId, haltedMidBatch: true },
      });
      break;
    }
    try {
      const outcome = await payOneCreator(brandId, e, campaignId);
      if (outcome === "sent" || outcome === "in-flight") sentOrInFlight += 1;
    } catch (err) {
      // payOneCreator handles its own failures; this is a last-resort guard so one
      // creator's unexpected throw can never abort the rest of the batch.
      console.error(
        `[wise-batch] unexpected error paying payment ${e.paymentId}`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  // Finalize the reservation. If any row moved (or may have moved) money, COMMIT the
  // durable hold so a concurrent process can't re-spend the same balance and reconciliation
  // releases it on CONFIRM. If NOTHING was sent (all skipped/definitively failed, or the
  // emergency stop halted before the first claim), RELEASE it so the balance frees up now.
  if (sentOrInFlight > 0) {
    await commitReservation(reservation.reservationId);
  } else {
    await releaseReservation(reservation.reservationId);
  }
}
