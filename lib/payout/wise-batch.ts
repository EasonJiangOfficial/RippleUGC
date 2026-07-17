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
  getWiseTransferStatus,
} from "@/lib/payout/wise-payouts";
import {
  mapWiseStateToPaymentStatus,
  isWiseReversalState,
} from "@/lib/payout/wise-webhook";
import { WISE_PAYMENT_PROVIDER } from "@/lib/payout/wise-batch-queue";
import { parseWiseEmail } from "@/lib/payout/wise-eligibility";
import { acquirePayCycleBoundaryLock } from "@/lib/pay-cycle-boundary-lock";
import { createNotification } from "@/lib/notification-service";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { getWisePayoutsEnabled } from "@/lib/site-settings";

interface EligiblePayout {
  paymentId: string;
  creatorId: string;
  amount: number;
  wiseEmail: string;
  recipientName: string;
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
    });
  }
  return eligible;
}

/** Pays one creator with full failure isolation. Never throws. */
async function payOneCreator(
  brandId: string,
  e: EligiblePayout,
  campaignId: string | null,
): Promise<void> {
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
  if (claim.count === 0) return; // already claimed by the manual lane or a prior run

  const result = await sendWisePayout(
    brandId,
    {
      paymentId: e.paymentId,
      recipientEmail: e.wiseEmail,
      recipientName: e.recipientName,
      amount: e.amount,
      currency: "USD",
    },
    {
      // Codex F3(a): persist providerPayoutId the INSTANT the transfer is created,
      // BEFORE funding — shrinks the create→fund window in which a worker kill would
      // otherwise leave a SENT/null-id row invisible to every reconciler.
      onTransferCreated: async (transferId) => {
        const idStr = String(transferId);
        await prisma.$transaction(async (db) => {
          await db.payment.update({
            where: { id: e.paymentId },
            data: { providerPayoutId: idStr },
          });
          await db.paymentTransaction.upsert({
            where: { paymentId: e.paymentId },
            create: {
              paymentId: e.paymentId,
              provider: WISE_PAYMENT_PROVIDER,
              providerPayoutId: idStr,
              providerStatus: "CREATED",
              responsePayload: { transferId } as unknown as object,
            },
            update: { providerPayoutId: idStr, providerStatus: "CREATED" },
          });
        });
      },
    },
  );

  if (!result.ok) {
    const failureReason = result.error ?? "Unknown Wise error";

    // Codex G3(F4): a Wise transfer was CREATED but its funding outcome is
    // INDETERMINATE (a network error/timeout/5xx after create). We do NOT know
    // whether Wise moved the money, so we must NOT guess FAILED. The row is already
    // SENT (the claim set it) with the transferId persisted by the pre-fund
    // onTransferCreated hook — LEAVE it SENT so the hourly track backstop + the 6h
    // stuck alert reconcile it. Alert-only; never notify the creator (unconfirmed).
    if (result.fundingOutcome === "AMBIGUOUS" && result.transferId != null) {
      const transferIdStr = String(result.transferId);
      await prisma.$transaction(async (db) => {
        // Defensive id persist (the hook already did this); NEVER touch status.
        await db.payment.update({
          where: { id: e.paymentId },
          data: { providerPayoutId: transferIdStr },
        });
        await db.paymentTransaction.upsert({
          where: { paymentId: e.paymentId },
          create: {
            paymentId: e.paymentId,
            provider: WISE_PAYMENT_PROVIDER,
            providerPayoutId: transferIdStr,
            providerStatus: "FUNDING_INDETERMINATE",
            responsePayload: { error: failureReason } as unknown as object,
          },
          update: {
            providerPayoutId: transferIdStr,
            providerStatus: "FUNDING_INDETERMINATE",
            responsePayload: { error: failureReason } as unknown as object,
          },
        });
      });
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.WISE_BATCH_PAYOUTS,
        code: ALERT_CODES.WISE_FUND_INDETERMINATE,
        message: `Payment ${e.paymentId}: Wise funding outcome INDETERMINATE (${failureReason}) after transfer ${transferIdStr} was created. Left SENT for reconciliation — the hourly track backstop + the 6h stuck alert resolve it. No creator notification sent (money unconfirmed).`,
        entityType: "payment",
        entityId: e.paymentId,
        context: {
          paymentId: e.paymentId,
          brandId,
          transferId: result.transferId,
        },
      });
      return;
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
            ? { providerPayoutId: String(result.transferId) }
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
          responsePayload: { error: failureReason } as unknown as object,
        },
        update: {
          providerPayoutId: result.transferId ? String(result.transferId) : null,
          providerStatus: "FAILED",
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
      linkUrl: `/brand/payments/${e.paymentId}`,
    });
    return;
  }

  // MANDATORY: persist providerPayoutId = transferId. The Wise webhook joins
  // reconciliation on it — an unsaved id leaves the row permanently stuck SENT.
  const transferIdStr = result.transferId != null ? String(result.transferId) : null;
  await prisma.$transaction(async (db) => {
    await db.payment.update({
      where: { id: e.paymentId },
      data: { providerPayoutId: transferIdStr, failureReason: null },
    });
    await db.paymentTransaction.upsert({
      where: { paymentId: e.paymentId },
      create: {
        paymentId: e.paymentId,
        provider: WISE_PAYMENT_PROVIDER,
        providerPayoutId: transferIdStr,
        providerStatus: "SENT",
        responsePayload: {
          transferId: result.transferId,
          quoteId: result.quoteId,
          recipientId: result.recipientId,
        } as unknown as object,
      },
      update: {
        providerPayoutId: transferIdStr,
        providerStatus: "SENT",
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
    linkUrl: `/creator/payments`,
  });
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
  if (cycle.payoutRoute !== "WISE_BATCH") {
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

  // Codex G2(F7): FRESH kill-switch recheck (the batch was queued at close; the admin
  // may have flipped `wisePayoutsEnabled` OFF since). When OFF: send NOTHING, leave the
  // eligible rows provider=WISE PENDING (recoverable via the operator retry endpoint
  // once turned back on), record ONE alert, and return. The G1 un-stamp above already
  // ran, so ineligible rows revert regardless of the switch.
  if (!(await getWisePayoutsEnabled({ fresh: true }))) {
    await recordAlert({
      severity: "WARN",
      source: ALERT_SOURCES.WISE_BATCH_PAYOUTS,
      code: ALERT_CODES.WISE_BATCH_KILLED_BY_SWITCH,
      message: `Wise batch for cycle ${payCycleId} was HALTED: the admin Wise payouts kill switch is OFF. ${eligible.length} eligible creator row(s) were left provider=WISE PENDING — nothing was sent. Turn the switch back on and use the cycle's "retry Wise batch" action, or pay these creators via the manual Wise lane.`,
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

  // ── ALL-OR-NOTHING BALANCE PRE-FLIGHT ────────────────────────────────────
  // Codex F4/F5(c): the wise-batch worker runs at concurrency 1 PER PROCESS
  // (worker/index.ts) — NOT a global guarantee (up to 3 housekeeping processes run).
  // This read sits IMMEDIATELY before the send loop below (nothing mutates the balance
  // between here and the first send). The residual cross-process drain is caught
  // per-transfer by Wise's own insufficient-balance rejection, now parsed as a
  // definitive REJECTED (see payOneCreator's FAILED branch).
  const balance = await getWiseAvailableBalance(brandId, "USD");
  const balanceCents = balance.ok ? Math.round(balance.availableUsd * 100) : 0;
  const funded = balance.ok && balanceCents >= eligibleTotalCents;
  if (!funded) {
    // Send NOTHING; leave every eligible row PENDING; alert the brand to top up. An
    // unknown balance (balance.ok === false) fails CLOSED for the same reason.
    // Codex G4(F2): the copy no longer says "re-close" (impossible — the close route
    // 400s a non-OPEN cycle). Direct the brand to top up + use the retry action.
    await createNotification({
      userId: brandId,
      type: "PAYMENT_FAILED",
      title: "Top up your Wise balance",
      body: balance.ok
        ? `Your available Wise balance ($${balance.availableUsd.toFixed(2)}) is short of the $${eligibleTotalUsd.toFixed(2)} needed to pay this cycle's creators. No one was paid — top up your Wise balance, then use "Retry Wise payout" on this cycle, or pay them manually.`
        : `We couldn't confirm your Wise balance, so no creators were paid for this cycle. Check your Wise connection, then use "Retry Wise payout" on this cycle, or pay them manually.`,
      linkUrl: `/brand/payments`,
    });
    return;
  }

  // ── Funded: pay each eligible creator with per-creator failure isolation ──
  for (const e of eligible) {
    // F8-wise: re-read the kill switch FRESH before EACH send (not just once at the top
    // of the batch). An operator flipping `wisePayoutsEnabled` OFF mid-batch — mid-
    // incident — must stop every creator not yet sent. On OFF: stop here; the remaining
    // eligible rows stay provider=WISE PENDING (recoverable via the cycle's retry
    // action). Entity-scoped per cycle → the alert dedupes with the pre-loop one.
    if (!(await getWisePayoutsEnabled({ fresh: true }))) {
      await recordAlert({
        severity: "WARN",
        source: ALERT_SOURCES.WISE_BATCH_PAYOUTS,
        code: ALERT_CODES.WISE_BATCH_KILLED_BY_SWITCH,
        message: `Wise batch for cycle ${payCycleId} was HALTED MID-BATCH: the admin Wise payouts kill switch was flipped OFF while sending. Creators not yet sent were left provider=WISE PENDING — turn the switch back on and use the cycle's "retry Wise batch" action, or pay them via the manual Wise lane.`,
        entityType: "payCycle",
        entityId: payCycleId,
        context: { payCycleId, brandId, haltedMidBatch: true },
      });
      return;
    }
    try {
      await payOneCreator(brandId, e, campaignId);
    } catch (err) {
      // payOneCreator handles its own failures; this is a last-resort guard so one
      // creator's unexpected throw can never abort the rest of the batch.
      console.error(
        `[wise-batch] unexpected error paying payment ${e.paymentId}`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }
}

/**
 * Track backstop (hourly): for missed webhooks, poll Wise for stale SENT WISE rows
 * and advance any that reached a terminal transfer state. Idempotent — only rows
 * still SENT are advanced, never regressing a terminal state the webhook already set.
 */
export async function runWiseBatchTracking(): Promise<void> {
  const STALE_MS = 60 * 60 * 1000; // poll rows sent > 1h ago
  // A SENT + id-set row whose Wise transfer is STILL non-terminal this long after
  // send is STUCK: the Codex F3(a) pre-fund id persist means a worker kill BETWEEN
  // the transferId persist and fundTransfer leaves the transfer created-but-UNFUNDED
  // (Wise reports it incoming_payment_waiting → maps back to SENT → the advance below
  // no-ops on it forever), or it is otherwise wedged non-terminal until Wise
  // expires/cancels it days later — the creator sits unpaid with no other signal. We
  // alert ops once per row (entity-scoped dedup) so a human funds/re-drives/cancels it
  // in Wise by hand; we NEVER auto-fund/auto-cancel (money state must not be guessed).
  const STUCK_NONTERMINAL_MS = 6 * 60 * 60 * 1000; // 6h
  const cutoff = new Date(Date.now() - STALE_MS);
  const stuckCutoff = new Date(Date.now() - STUCK_NONTERMINAL_MS);
  const rows = await prisma.payment.findMany({
    where: {
      provider: WISE_PAYMENT_PROVIDER,
      status: "SENT",
      providerPayoutId: { not: null },
      sentAt: { lt: cutoff },
    },
    // creatorId/amount/currency are needed to fire the SAME PAYMENT_CONFIRMED
    // creator notification the webhook path sends when IT wins (Codex F6).
    // payCycleId/sentAt feed the stuck-non-terminal ops alert below.
    select: {
      id: true,
      brandId: true,
      creatorId: true,
      providerPayoutId: true,
      amount: true,
      currency: true,
      payCycleId: true,
      sentAt: true,
    },
    take: 200,
  });

  for (const row of rows) {
    if (!row.brandId || !row.providerPayoutId) continue;
    const transferId = Number(row.providerPayoutId);
    if (!Number.isFinite(transferId)) continue;

    const status = await getWiseTransferStatus(row.brandId, transferId);
    if (!status) continue;
    const next = mapWiseStateToPaymentStatus(status.status);
    if (next !== "CONFIRMED" && next !== "FAILED") {
      // Non-terminal: the CONFIRMED/FAILED advance below cannot run. If the row has
      // been stuck in this non-terminal state past STUCK_NONTERMINAL_MS, alert ops
      // once (recordAlert dedupes on the source:code:payment fingerprint across the
      // hourly ticks). Alert-only — never mutate the money row from a guessed state.
      if (row.sentAt && row.sentAt < stuckCutoff) {
        const ageHours = Math.floor(
          (Date.now() - row.sentAt.getTime()) / (60 * 60 * 1000),
        );
        await recordAlert({
          severity: "ERROR",
          source: ALERT_SOURCES.WISE_BATCH_PAYOUTS,
          code: ALERT_CODES.WISE_BATCH_SENT_STUCK_NONTERMINAL,
          message: `Payment ${row.id} is SENT + provider=WISE with providerPayoutId ${row.providerPayoutId} (Wise transfer ${transferId}) but its Wise transfer is still in the NON-TERMINAL state "${status.status}" ~${ageHours}h after send. A worker kill between the transfer-id persist and funding can leave the transfer created-but-UNFUNDED (Wise reports incoming_payment_waiting), or it is otherwise wedged non-terminal and will silently expire days later — the creator sits unpaid with no other signal. Check transfer ${transferId} in Wise: if unfunded, fund/re-drive it; if it will not settle, cancel it and pay via the manual Wise lane. (Alert-only — no auto-fund/auto-cancel.)`,
          entityType: "payment",
          entityId: row.id,
          context: {
            paymentId: row.id,
            brandId: row.brandId,
            payCycleId: row.payCycleId,
            transferId,
            wiseStatus: status.status,
            sentAt: row.sentAt,
            ageHours,
          },
        });
      }
      continue;
    }

    // Only advance a row still SENT — the webhook may have set a terminal state in
    // the meantime; never overwrite it (mirrors the webhook's terminal guard). The
    // count===1 result is the single-winner signal used to fire the notification
    // exactly once (F6): if the webhook already advanced it, count===0 → no dupe.
    const { count } = await prisma.payment.updateMany({
      where: { id: row.id, status: "SENT" },
      data:
        next === "CONFIRMED"
          ? { status: "CONFIRMED", confirmedAt: new Date() }
          : { status: "FAILED", failureReason: `Wise transfer ${status.status}` },
    });
    if (count !== 1) continue; // lost the race — the webhook already notified

    // Codex F6: when the backstop (not the webhook) wins the CONFIRMED transition,
    // it must still send the creator the PAYMENT_CONFIRMED notification the webhook
    // path would have. Without this, a webhook that no-matched (arrived before the
    // providerPayoutId was persisted) leaves the creator silently unpaid-of-notice.
    if (next === "CONFIRMED" && row.creatorId) {
      await createNotification({
        userId: row.creatorId,
        type: "PAYMENT_CONFIRMED",
        title: "Payment received",
        body: `Your payout of $${toNum(row.amount).toFixed(2)} ${row.currency} has been confirmed.`,
        linkUrl: `/creator/payments`,
      });
    }
  }
}

/**
 * F9 — CONFIRMED reversal poll backstop (hourly). A reversal webhook that arrives AFTER
 * a payout is CONFIRMED (funds_refunded / charged_back / bounced_back-then-refunded) is
 * alert-only in the webhook path — but if that webhook is MISSED, the reversal is
 * permanently invisible: the SENT track backstop skips CONFIRMED rows, and nothing else
 * re-checks them. Re-poll recently-CONFIRMED WISE transfers for a late reversal and
 * alert (WISE_PAYOUT_REVERSED_POST_CONFIRM) + notify the brand — NEVER mutating status
 * (post-CONFIRM reversal accounting is the owner's decision, same as the webhook path).
 * Entity-scoped per payment so it dedupes across hourly ticks.
 */
export async function runWiseConfirmedReversalBackstop(): Promise<void> {
  // Wise can return funds days-to-weeks later (ACH-style returns, recipient disputes),
  // so look back a generous window. recordAlert dedup keeps repeated ticks quiet.
  const WINDOW_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
  const windowStart = new Date(Date.now() - WINDOW_MS);
  const rows = await prisma.payment.findMany({
    where: {
      provider: WISE_PAYMENT_PROVIDER,
      status: "CONFIRMED",
      providerPayoutId: { not: null },
      confirmedAt: { gt: windowStart },
    },
    select: {
      id: true,
      brandId: true,
      providerPayoutId: true,
      amount: true,
      currency: true,
      payCycleId: true,
    },
    take: 200,
  });

  for (const row of rows) {
    if (!row.brandId || !row.providerPayoutId) continue;
    const transferId = Number(row.providerPayoutId);
    if (!Number.isFinite(transferId)) continue;

    const status = await getWiseTransferStatus(row.brandId, transferId);
    if (!status) continue;
    if (!isWiseReversalState(status.status)) continue; // still delivered — nothing to do

    // A CONFIRMED payout whose Wise transfer now reports a reversal state: the money we
    // showed the creator as paid came back and the reversal webhook was missed. Alert +
    // notify; NEVER mutate the row (owner accounting decision), mirroring the webhook.
    await recordAlert({
      severity: "CRITICAL",
      source: ALERT_SOURCES.API_WISE_WEBHOOK,
      code: ALERT_CODES.WISE_PAYOUT_REVERSED_POST_CONFIRM,
      message: `Wise reversal "${status.status}" detected by the poll backstop for payment ${row.id} (transfer ${transferId}) that is ALREADY CONFIRMED — money shown to the creator as paid was returned/charged back and the reversal webhook was missed. The row is left CONFIRMED (reversal accounting is an owner decision); manual remediation required.`,
      entityType: "payment",
      entityId: row.id,
      context: {
        paymentId: row.id,
        brandId: row.brandId,
        payCycleId: row.payCycleId,
        transferId,
        wiseStatus: status.status,
        detectedBy: "poll-backstop",
      },
    });
    await createNotification({
      userId: row.brandId,
      type: "PAYMENT_FAILED",
      title: "Creator payout reversed",
      body: `A Wise payout that already completed for a creator was reversed (${status.status}). The money was returned but the creator still shows as paid — please review and remediate manually.`,
      linkUrl: `/brand/payments/${row.id}`,
    });
  }
}

/**
 * Sent/null-id sweep (hourly): the INVISIBLE strand (Codex F3(b)). A Payment
 * claimed SENT + provider=WISE whose providerPayoutId is still NULL past the
 * threshold is a row whose transfer creation never persisted an id — a worker kill
 * in the create→fund window, or a FAILED-persist tx that threw. Such a row is
 * invisible to resolveEligiblePayouts, the track backstop (requires providerPayoutId
 * not-null), and the strand observer (PENDING/APPROVED only), so it would sit SENT
 * forever with nobody paid and no signal.
 *
 * Alert-only: the Wise client cannot cleanly look a transfer up by
 * customerTransactionId to re-drive it, so an operator must reconcile by hand.
 * Entity-scoped per payment (dedupes across hourly ticks).
 */
export async function runWiseBatchSentNoIdSweep(): Promise<void> {
  const STALE_MS = 60 * 60 * 1000; // sweep rows SENT > 1h ago with no transferId
  const cutoff = new Date(Date.now() - STALE_MS);
  const rows = await prisma.payment.findMany({
    where: {
      provider: WISE_PAYMENT_PROVIDER,
      status: "SENT",
      providerPayoutId: null,
      sentAt: { lt: cutoff },
    },
    select: { id: true, brandId: true, payCycleId: true, sentAt: true },
    take: 200,
  });

  for (const row of rows) {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.WISE_BATCH_PAYOUTS,
      code: ALERT_CODES.WISE_BATCH_SENT_NO_TRANSFER_ID,
      message: `Payment ${row.id} is SENT + provider=WISE but has NO providerPayoutId over 1h after send — its Wise transfer id never persisted (a worker kill in the create→fund window, or a persist that threw). This row is invisible to the webhook/track reconcilers. Verify in Wise whether a transfer was created for this payment (reference "RippleUGC-${row.id.slice(0, 8)}") and reconcile by hand: if funded, set the transferId; if not, re-drive or pay manually.`,
      entityType: "payment",
      entityId: row.id,
      context: {
        paymentId: row.id,
        brandId: row.brandId,
        payCycleId: row.payCycleId,
        sentAt: row.sentAt,
      },
    });
  }
}

/**
 * Strand observer (hourly): a CLOSED cycle whose Payment rows are still sentinel-
 * stamped WISE and PENDING past the threshold means the batch never claimed them
 * (a post-commit enqueue failure, a job that errored before claiming, OR a short/
 * unfunded balance the brand hasn't topped up). Alert per cycle (entity-scoped so it
 * dedupes across ticks) — mirrors Connect's strand-recovery alerting.
 */
export async function runWiseBatchStrandObserver(): Promise<void> {
  const STRAND_MS = 2 * 60 * 60 * 1000; // alert cycles PENDING > 2h after close
  const cutoff = new Date(Date.now() - STRAND_MS);
  const stranded = await prisma.payCycle.findMany({
    where: {
      status: "CLOSED",
      // O-7b: scope to cycles actually CLOSED as a Wise batch. Without this, a CONNECT /
      // LEGACY_MANUAL cycle carrying a stray PENDING+WISE Payment row (e.g. a pessimistically
      // WISE-stamped creator on a mixed cycle) fired this strand alert, whose copy points the
      // operator at the "Retry Wise payout" action — which 409s for a non-WISE_BATCH cycle
      // (payoutRoute is asserted there). Restricting to payoutRoute=WISE_BATCH means the alert
      // only fires where its remediation is valid. (Legacy NULL-route cycles are excluded; their
      // Wise-retry advice would 409 anyway.)
      payoutRoute: "WISE_BATCH",
      closedAt: { lt: cutoff },
      payments: {
        some: {
          status: { in: ["PENDING", "APPROVED"] },
          provider: WISE_PAYMENT_PROVIDER,
          // Fix-round P (F-P5): only the IMMUTABLE close-time-eligible rows are the batch's
          // to pay, so only they can STRAND the batch. A PENDING+WISE row that was not
          // eligible at close (a post-close manual Wise attempt reverted to PENDING) is not
          // a batch strand — its own lane pays it; excluding it prevents a false strand
          // alert whose "Retry Wise payout" remediation would never touch it anyway.
          wiseEligibleAtClose: true,
        },
      },
    },
    select: { id: true, brandId: true },
    take: 100,
  });

  for (const cycle of stranded) {
    const pendingCount = await prisma.payment.count({
      where: {
        payCycleId: cycle.id,
        status: { in: ["PENDING", "APPROVED"] },
        provider: WISE_PAYMENT_PROVIDER,
        wiseEligibleAtClose: true,
      },
    });
    if (pendingCount === 0) continue;
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.WISE_BATCH_PAYOUTS,
      code: ALERT_CODES.WISE_BATCH_STRAND_DETECTED,
      message: `Pay cycle ${cycle.id} was CLOSED and routed to the Wise batch lane, but ${pendingCount} Payment row(s) are still PENDING+WISE over 2h after close — the batch never claimed them (a post-commit enqueue failure, a failed job, a short/unfunded Wise balance not yet topped up, OR the Wise kill switch was OFF). Top up the brand's Wise balance and use the cycle's "Retry Wise payout" action, or pay each creator by hand via THEIR OWN payout method's manual lane (Wise or PayPal). NOTE: if the batch never ran, these rows may include non-WISE-method creators that were pessimistically WISE-stamped at close and never un-stamped — pay those via their configured method (e.g. PayPal), not the Wise lane.`,
      entityType: "payCycle",
      entityId: cycle.id,
      context: { payCycleId: cycle.id, brandId: cycle.brandId, pendingCount },
    });
  }
}
