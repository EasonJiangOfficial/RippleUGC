import type Stripe from "stripe";
import { Prisma } from "@prisma/client";
import { STRIPE_CONNECT_ENABLED } from "@/lib/feature-flags";
import { prisma } from "@/lib/prisma";
import { getStripe } from "@/lib/stripe";
import {
  createTransfer,
  cycleTransferGroup,
  fundingIdempotencyKey,
  transferIdempotencyKey,
} from "@/lib/stripe/connect";

export const MIN_PAYOUT_AMOUNT_CENTS = 2_000;
const STRIPE_ACH_FEE_BPS = 80; // 0.8%
const STRIPE_ACH_FEE_CAP_CENTS = 500;

type PrismaTx = Omit<
  typeof prisma,
  "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends"
>;

export interface PrepareConnectPayoutsResult {
  payCycleFundingId: string;
  created: boolean;
  pendingTransferCount: number;
  ineligibleTransferCount: number;
  totalFundingAmountCents: number;
}

export interface StripeConnectJobResult {
  scanned: number;
  updated: number;
  skipped: number;
}

function enabled(): boolean {
  return STRIPE_CONNECT_ENABLED;
}

function decimalToCents(value: Prisma.Decimal | number | string): number {
  return new Prisma.Decimal(value).mul(100).toDecimalPlaces(0).toNumber();
}

function isUniqueConstraintError(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002"
  );
}

export function stripeAchFeeCents(totalAmountCents: number): number {
  if (totalAmountCents <= 0) return 0;
  return Math.min(
    Math.ceil((totalAmountCents * STRIPE_ACH_FEE_BPS) / 10_000),
    STRIPE_ACH_FEE_CAP_CENTS,
  );
}

function allocateNetTransferAmounts(
  grossAmountsCents: Array<{ creatorId: string; grossAmountCents: number }>,
): Map<string, { grossAmountCents: number; feeAmountCents: number; netAmountCents: number }> {
  const totalGross = grossAmountsCents.reduce(
    (sum, row) => sum + row.grossAmountCents,
    0,
  );
  const totalFee = stripeAchFeeCents(totalGross);
  let remainingFee = totalFee;
  const result = new Map<
    string,
    { grossAmountCents: number; feeAmountCents: number; netAmountCents: number }
  >();

  grossAmountsCents.forEach((row, index) => {
    const fee =
      index === grossAmountsCents.length - 1
        ? remainingFee
        : Math.floor((totalFee * row.grossAmountCents) / totalGross);
    remainingFee -= fee;
    result.set(row.creatorId, {
      grossAmountCents: row.grossAmountCents,
      feeAmountCents: fee,
      netAmountCents: Math.max(0, row.grossAmountCents - fee),
    });
  });

  return result;
}

function ineligibleReason(params: {
  grossAmountCents: number;
  hasReadyAccount: boolean;
}): string | null {
  if (params.grossAmountCents < MIN_PAYOUT_AMOUNT_CENTS) {
    return "Below $20 minimum payout threshold";
  }
  if (!params.hasReadyAccount) {
    return "Creator does not have a READY Stripe Connect payout account";
  }
  return null;
}

export async function prepareStripeConnectPayoutsForCycle(
  payCycleId: string,
): Promise<PrepareConnectPayoutsResult | null> {
  if (!enabled()) return null;

  try {
    const result = await prisma.$transaction(async (tx) => {
      return prepareStripeConnectPayoutsForCycleTx(tx, payCycleId);
    });
    if (result?.totalFundingAmountCents && result.totalFundingAmountCents > 0) {
      await enqueueStripeConnectFundingJob(payCycleId);
    }
    return result;
  } catch (err) {
    if (!isUniqueConstraintError(err)) throw err;
    const existing = await prisma.payCycleFunding.findUnique({
      where: { payCycleId },
      select: {
        id: true,
        totalAmountCents: true,
        transfers: { select: { transferStatus: true } },
      },
    });
    if (!existing) throw err;
    return {
      payCycleFundingId: existing.id,
      created: false,
      pendingTransferCount: existing.transfers.filter(
        (t) => t.transferStatus === "PENDING",
      ).length,
      ineligibleTransferCount: existing.transfers.filter(
        (t) => t.transferStatus === "INELIGIBLE",
      ).length,
      totalFundingAmountCents: existing.totalAmountCents,
    };
  }
}

async function prepareStripeConnectPayoutsForCycleTx(
  tx: PrismaTx,
  payCycleId: string,
): Promise<PrepareConnectPayoutsResult> {
  const existing = await tx.payCycleFunding.findUnique({
    where: { payCycleId },
    select: {
      id: true,
      totalAmountCents: true,
      transfers: { select: { transferStatus: true } },
    },
  });
  if (existing) {
    return {
      payCycleFundingId: existing.id,
      created: false,
      pendingTransferCount: existing.transfers.filter(
        (t) => t.transferStatus === "PENDING",
      ).length,
      ineligibleTransferCount: existing.transfers.filter(
        (t) => t.transferStatus === "INELIGIBLE",
      ).length,
      totalFundingAmountCents: existing.totalAmountCents,
    };
  }

  const payCycle = await tx.payCycle.findUnique({
    where: { id: payCycleId },
    select: {
      id: true,
      brandId: true,
      entries: {
        select: { creatorId: true, totalPay: true },
      },
    },
  });
  if (!payCycle) throw new Error("Pay cycle not found");

  const positiveEntries = payCycle.entries
    .map((entry) => ({
      creatorId: entry.creatorId,
      grossAmountCents: decimalToCents(entry.totalPay),
    }))
    .filter((entry) => entry.grossAmountCents > 0);

  const creatorIds = positiveEntries.map((entry) => entry.creatorId);
  const readyAccounts =
    creatorIds.length === 0
      ? []
      : await tx.connectedPayoutAccount.findMany({
          where: {
            userId: { in: creatorIds },
            status: "READY",
            payoutsEnabled: true,
            transfersActive: true,
          },
          select: { userId: true },
        });
  const readyCreatorIds = new Set(readyAccounts.map((row) => row.userId));

  const fundableGrossRows = positiveEntries.filter(
    (entry) =>
      entry.grossAmountCents >= MIN_PAYOUT_AMOUNT_CENTS &&
      readyCreatorIds.has(entry.creatorId),
  );
  const netByCreator = allocateNetTransferAmounts(fundableGrossRows);
  const totalFundingAmountCents = fundableGrossRows.reduce(
    (sum, row) => sum + row.grossAmountCents,
    0,
  );

  const funding = await tx.payCycleFunding.create({
    data: {
      payCycleId,
      brandId: payCycle.brandId,
      totalAmountCents: totalFundingAmountCents,
      idempotencyKey: fundingIdempotencyKey(payCycleId),
      status: totalFundingAmountCents > 0 ? "PENDING" : "FUNDS_AVAILABLE",
      ...(totalFundingAmountCents === 0 ? { availableAt: new Date() } : {}),
    },
    select: { id: true },
  });

  if (positiveEntries.length > 0) {
    await tx.payoutTransfer.createMany({
      data: positiveEntries.map((entry) => {
        const reason = ineligibleReason({
          grossAmountCents: entry.grossAmountCents,
          hasReadyAccount: readyCreatorIds.has(entry.creatorId),
        });
        const net = netByCreator.get(entry.creatorId);
        return {
          payCycleFundingId: funding.id,
          payCycleId,
          userId: entry.creatorId,
          amountCents: reason ? entry.grossAmountCents : (net?.netAmountCents ?? 0),
          idempotencyKey: transferIdempotencyKey(payCycleId, entry.creatorId),
          transferStatus: reason ? "INELIGIBLE" : "PENDING",
          payoutStatus: "UNKNOWN",
          failureReason: reason,
        };
      }),
      skipDuplicates: true,
    });
  }

  return {
    payCycleFundingId: funding.id,
    created: true,
    pendingTransferCount: fundableGrossRows.length,
    ineligibleTransferCount: positiveEntries.length - fundableGrossRows.length,
    totalFundingAmountCents,
  };
}

export async function enqueueStripeConnectFundingJob(
  payCycleId: string,
): Promise<void> {
  if (!enabled()) return;
  const { stripeConnectPayoutQueue } = await import("@/lib/queue");
  await stripeConnectPayoutQueue.add(
    "fund-pay-cycle",
    { kind: "fund", payCycleId },
    { jobId: `stripe-connect-fund:${payCycleId}` },
  );
}

export async function runStripeConnectFundJob(params: {
  payCycleId?: string;
  payCycleFundingId?: string;
} = {}): Promise<StripeConnectJobResult> {
  if (!enabled()) return { scanned: 0, updated: 0, skipped: 0 };

  const funding = await prisma.payCycleFunding.findFirst({
    where: {
      ...(params.payCycleFundingId ? { id: params.payCycleFundingId } : {}),
      ...(params.payCycleId ? { payCycleId: params.payCycleId } : {}),
      status: "PENDING",
    },
    select: {
      id: true,
      payCycleId: true,
      brandId: true,
      totalAmountCents: true,
      idempotencyKey: true,
    },
  });
  if (!funding) return { scanned: 0, updated: 0, skipped: 1 };

  if (funding.totalAmountCents <= 0) {
    const done = await prisma.payCycleFunding.updateMany({
      where: { id: funding.id, status: "PENDING" },
      data: { status: "FUNDS_AVAILABLE", availableAt: new Date() },
    });
    return { scanned: 1, updated: done.count, skipped: 0 };
  }

  const source = await prisma.brandFundingSource.findUnique({
    where: { brandId: funding.brandId },
    select: {
      status: true,
      stripeCustomerId: true,
      stripePaymentMethodId: true,
      stripeMandateId: true,
    },
  });
  if (
    !source ||
    source.status !== "ACTIVE" ||
    !source.stripePaymentMethodId
  ) {
    await prisma.payCycleFunding.updateMany({
      where: { id: funding.id, status: "PENDING" },
      data: { status: "FAILED" },
    });
    return { scanned: 1, updated: 0, skipped: 1 };
  }

  const claim = await prisma.payCycleFunding.updateMany({
    where: { id: funding.id, status: "PENDING" },
    data: { status: "PAYMENT_PROCESSING" },
  });
  if (claim.count !== 1) return { scanned: 1, updated: 0, skipped: 1 };

  try {
    const paymentIntent = await getStripe().paymentIntents.create(
      {
        amount: funding.totalAmountCents,
        currency: "usd",
        customer: source.stripeCustomerId,
        payment_method: source.stripePaymentMethodId,
        payment_method_types: ["us_bank_account"],
        confirm: true,
        off_session: true,
        ...(source.stripeMandateId ? { mandate: source.stripeMandateId } : {}),
        transfer_group: cycleTransferGroup(funding.payCycleId),
        metadata: {
          kind: "pay_cycle_funding",
          payCycleId: funding.payCycleId,
          brandId: funding.brandId,
        },
      } satisfies Stripe.PaymentIntentCreateParams,
      { idempotencyKey: funding.idempotencyKey },
    );

    await prisma.payCycleFunding.updateMany({
      where: { id: funding.id, status: "PAYMENT_PROCESSING" },
      data: {
        stripePaymentIntentId: paymentIntent.id,
        status:
          paymentIntent.status === "succeeded"
            ? "PAYMENT_SUCCEEDED"
            : paymentIntent.status === "requires_payment_method" ||
                paymentIntent.status === "canceled"
              ? "FAILED"
              : "PAYMENT_PROCESSING",
      },
    });
    return { scanned: 1, updated: 1, skipped: 0 };
  } catch (err) {
    await prisma.payCycleFunding.updateMany({
      where: {
        id: funding.id,
        status: "PAYMENT_PROCESSING",
        stripePaymentIntentId: null,
      },
      data: { status: "PENDING" },
    });
    throw err;
  }
}

function paymentIntentIdFromCharge(charge: Stripe.Charge): string | null {
  const pi = charge.payment_intent;
  if (!pi) return null;
  return typeof pi === "string" ? pi : pi.id;
}

async function paymentIntentWhere(paymentIntent: Stripe.PaymentIntent) {
  const payCycleId = paymentIntent.metadata?.payCycleId;
  return {
    OR: [
      { stripePaymentIntentId: paymentIntent.id },
      ...(payCycleId ? [{ payCycleId }] : []),
    ],
  };
}

export async function handleFundingPaymentIntentSucceeded(
  paymentIntent: Stripe.PaymentIntent,
): Promise<{ count: number }> {
  if (!enabled()) return { count: 0 };
  return prisma.payCycleFunding.updateMany({
    where: {
      ...(await paymentIntentWhere(paymentIntent)),
      status: { in: ["PENDING", "PAYMENT_PROCESSING"] },
    },
    data: {
      stripePaymentIntentId: paymentIntent.id,
      status: "PAYMENT_SUCCEEDED",
    },
  });
}

export async function handleFundingPaymentIntentFailed(
  paymentIntent: Stripe.PaymentIntent,
): Promise<{ count: number }> {
  if (!enabled()) return { count: 0 };
  return prisma.payCycleFunding.updateMany({
    where: await paymentIntentWhere(paymentIntent),
    data: {
      stripePaymentIntentId: paymentIntent.id,
      status: "FAILED",
    },
  });
}

export async function handleFundingChargeDisputeCreated(
  dispute: Stripe.Dispute,
): Promise<{ count: number }> {
  if (!enabled()) return { count: 0 };
  const chargeId =
    typeof dispute.charge === "string" ? dispute.charge : dispute.charge?.id;
  if (!chargeId) return { count: 0 };
  const charge =
    typeof dispute.charge === "string"
      ? await getStripe().charges.retrieve(chargeId)
      : dispute.charge;
  const paymentIntentId = paymentIntentIdFromCharge(charge as Stripe.Charge);
  if (!paymentIntentId) return { count: 0 };
  return prisma.payCycleFunding.updateMany({
    where: { stripePaymentIntentId: paymentIntentId },
    data: { status: "DISPUTED" },
  });
}

async function retrieveBalanceTransaction(
  charge: Stripe.Charge,
): Promise<Stripe.BalanceTransaction | null> {
  const bt = charge.balance_transaction;
  if (!bt) return null;
  if (typeof bt !== "string") return bt;
  return getStripe().balanceTransactions.retrieve(bt);
}

async function latestCharge(
  paymentIntent: Stripe.PaymentIntent,
): Promise<Stripe.Charge | null> {
  const charge = paymentIntent.latest_charge;
  if (!charge) return null;
  if (typeof charge !== "string") return charge as Stripe.Charge;
  return getStripe().charges.retrieve(charge);
}

async function isPaymentIntentBalanceAvailable(
  paymentIntent: Stripe.PaymentIntent,
): Promise<{ available: boolean; availableAt: Date | null }> {
  const charge = await latestCharge(paymentIntent);
  if (!charge) return { available: false, availableAt: null };
  const balanceTransaction = await retrieveBalanceTransaction(charge);
  if (!balanceTransaction) return { available: false, availableAt: null };
  return {
    available: balanceTransaction.status === "available",
    availableAt:
      typeof balanceTransaction.available_on === "number"
        ? new Date(balanceTransaction.available_on * 1000)
        : null,
  };
}

export async function runStripeConnectFundingReconciliation(params: {
  limit?: number;
} = {}): Promise<StripeConnectJobResult> {
  if (!enabled()) return { scanned: 0, updated: 0, skipped: 0 };
  const rows = await prisma.payCycleFunding.findMany({
    where: {
      status: { in: ["PAYMENT_PROCESSING", "PAYMENT_SUCCEEDED"] },
      stripePaymentIntentId: { not: null },
    },
    select: { id: true, stripePaymentIntentId: true, status: true },
    orderBy: { updatedAt: "asc" },
    take: params.limit ?? 50,
  });

  let updated = 0;
  let skipped = 0;
  for (const row of rows) {
    if (!row.stripePaymentIntentId) {
      skipped += 1;
      continue;
    }
    const paymentIntent = await getStripe().paymentIntents.retrieve(
      row.stripePaymentIntentId,
      { expand: ["latest_charge.balance_transaction"] },
    );

    if (
      paymentIntent.status === "requires_payment_method" ||
      paymentIntent.status === "canceled"
    ) {
      const failed = await prisma.payCycleFunding.updateMany({
        where: { id: row.id, status: { in: ["PAYMENT_PROCESSING", "PAYMENT_SUCCEEDED"] } },
        data: { status: "FAILED" },
      });
      updated += failed.count;
      continue;
    }

    if (paymentIntent.status !== "succeeded") {
      skipped += 1;
      continue;
    }

    if (row.status === "PAYMENT_PROCESSING") {
      const succeeded = await prisma.payCycleFunding.updateMany({
        where: { id: row.id, status: "PAYMENT_PROCESSING" },
        data: { status: "PAYMENT_SUCCEEDED" },
      });
      updated += succeeded.count;
    }

    const availability = await isPaymentIntentBalanceAvailable(paymentIntent);
    if (!availability.available) {
      skipped += 1;
      continue;
    }
    const available = await prisma.payCycleFunding.updateMany({
      where: { id: row.id, status: "PAYMENT_SUCCEEDED" },
      data: {
        status: "FUNDS_AVAILABLE",
        availableAt: availability.availableAt ?? new Date(),
      },
    });
    updated += available.count;
  }

  return { scanned: rows.length, updated, skipped };
}

export async function runStripeConnectTransferJob(params: {
  limit?: number;
} = {}): Promise<StripeConnectJobResult> {
  if (!enabled()) return { scanned: 0, updated: 0, skipped: 0 };
  const rows = await prisma.payoutTransfer.findMany({
    where: {
      transferStatus: "PENDING",
      funding: { status: "FUNDS_AVAILABLE" },
    },
    select: {
      id: true,
      payCycleId: true,
      userId: true,
      amountCents: true,
      idempotencyKey: true,
      funding: { select: { payCycleId: true } },
      user: {
        select: {
          connectedPayoutAccount: {
            select: {
              stripeAccountId: true,
              status: true,
              payoutsEnabled: true,
              transfersActive: true,
            },
          },
        },
      },
    },
    orderBy: { createdAt: "asc" },
    take: params.limit ?? 100,
  });

  let updated = 0;
  let skipped = 0;
  for (const row of rows) {
    const account = row.user.connectedPayoutAccount;
    if (
      !account ||
      account.status !== "READY" ||
      !account.payoutsEnabled ||
      !account.transfersActive
    ) {
      const ineligible = await prisma.payoutTransfer.updateMany({
        where: { id: row.id, transferStatus: "PENDING" },
        data: {
          transferStatus: "INELIGIBLE",
          failureReason: "Creator does not have a READY Stripe Connect payout account",
        },
      });
      updated += ineligible.count;
      continue;
    }

    if (row.amountCents <= 0) {
      const ineligible = await prisma.payoutTransfer.updateMany({
        where: { id: row.id, transferStatus: "PENDING" },
        data: {
          transferStatus: "INELIGIBLE",
          failureReason: "Transfer amount is zero after fees",
        },
      });
      updated += ineligible.count;
      continue;
    }

    const claim = await prisma.payoutTransfer.updateMany({
      where: { id: row.id, transferStatus: "PENDING" },
      data: { transferStatus: "PROCESSING", failureReason: null },
    });
    if (claim.count !== 1) {
      skipped += 1;
      continue;
    }

    try {
      const transfer = await createTransfer({
        amountCents: row.amountCents,
        destinationAccountId: account.stripeAccountId,
        idempotencyKey: row.idempotencyKey,
        transferGroup: cycleTransferGroup(row.funding.payCycleId),
        metadata: {
          kind: "pay_cycle_payout",
          payCycleId: row.payCycleId,
          userId: row.userId,
          payoutTransferId: row.id,
        },
      });
      await prisma.payoutTransfer.updateMany({
        where: { id: row.id, transferStatus: "PROCESSING" },
        data: {
          stripeTransferId: transfer.id,
          transferStatus: "TRANSFERRED",
          payoutStatus: "IN_TRANSIT",
          failureReason: null,
        },
      });
      updated += 1;
    } catch (err) {
      await prisma.payoutTransfer.updateMany({
        where: {
          id: row.id,
          transferStatus: "PROCESSING",
          stripeTransferId: null,
        },
        data: {
          transferStatus: "PENDING",
          failureReason: err instanceof Error ? err.message : String(err),
        },
      });
      throw err;
    }
  }

  return { scanned: rows.length, updated, skipped };
}

export async function handlePayoutTransferEvent(
  transfer: Stripe.Transfer,
  eventType: "transfer.created" | "transfer.reversed" | "transfer.updated",
): Promise<{ count: number }> {
  if (!enabled()) return { count: 0 };
  const metadataTransferId = transfer.metadata?.payoutTransferId;
  const payCycleId = transfer.metadata?.payCycleId;
  const userId = transfer.metadata?.userId;
  const reversed = eventType === "transfer.reversed" || transfer.reversed === true;
  const where =
    metadataTransferId != null
      ? { id: metadataTransferId }
      : transfer.id
        ? { stripeTransferId: transfer.id }
        : payCycleId && userId
          ? { payCycleId, userId }
          : null;
  if (!where) return { count: 0 };

  return prisma.payoutTransfer.updateMany({
    where,
    data: {
      stripeTransferId: transfer.id,
      transferStatus: reversed ? "REVERSED" : "TRANSFERRED",
      payoutStatus: reversed ? "FAILED" : "IN_TRANSIT",
      failureReason: reversed ? "Stripe transfer reversed" : null,
    },
  });
}

export async function handleConnectedAccountPayoutEvent(
  payout: Stripe.Payout,
  stripeAccountId: string | undefined,
  status: "PAID" | "FAILED",
): Promise<{ count: number }> {
  if (!enabled() || !stripeAccountId) return { count: 0 };
  return prisma.payoutTransfer.updateMany({
    where: {
      transferStatus: "TRANSFERRED",
      payoutStatus: { not: status },
      user: {
        connectedPayoutAccount: {
          stripeAccountId,
        },
      },
    },
    data: {
      payoutStatus: status,
      failureReason:
        status === "FAILED"
          ? payout.failure_message ?? payout.failure_code ?? "Stripe payout failed"
          : null,
    },
  });
}

export async function runStripeConnectPayoutTracking(params: {
  limit?: number;
} = {}): Promise<StripeConnectJobResult> {
  if (!enabled()) return { scanned: 0, updated: 0, skipped: 0 };
  const rows = await prisma.payoutTransfer.findMany({
    where: {
      transferStatus: "TRANSFERRED",
      payoutStatus: "UNKNOWN",
    },
    select: { id: true },
    take: params.limit ?? 100,
  });
  if (rows.length === 0) return { scanned: 0, updated: 0, skipped: 0 };
  const update = await prisma.payoutTransfer.updateMany({
    where: { id: { in: rows.map((row) => row.id) }, payoutStatus: "UNKNOWN" },
    data: { payoutStatus: "IN_TRANSIT" },
  });
  return { scanned: rows.length, updated: update.count, skipped: 0 };
}

export async function runStripeConnectMoneyMovementReconciliation(): Promise<{
  funding: StripeConnectJobResult;
  transfers: StripeConnectJobResult;
  payouts: StripeConnectJobResult;
}> {
  if (!enabled()) {
    return {
      funding: { scanned: 0, updated: 0, skipped: 0 },
      transfers: { scanned: 0, updated: 0, skipped: 0 },
      payouts: { scanned: 0, updated: 0, skipped: 0 },
    };
  }
  const funding = await runStripeConnectFundingReconciliation();
  const transfers = await runStripeConnectTransferJob();
  const payouts = await runStripeConnectPayoutTracking();
  return { funding, transfers, payouts };
}
