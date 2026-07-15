/**
 * Referral withdrawal — batch APPROVED commissions and pay via Stripe Connect.
 */
import { randomUUID } from "node:crypto";
import type Stripe from "stripe";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getStripeConnectEnabled } from "@/lib/site-settings";
import { createTransfer } from "@/lib/stripe/connect";
import { computeAvailableBalance } from "@/lib/referral/balance";
import {
  getReferralProgramSettings,
  isReferralProgramActive,
} from "@/lib/referral/settings";
import { sendReferralWithdrawalPaidEmail } from "@/lib/referral/emails";

export class ReferralWithdrawalError extends Error {
  constructor(
    message: string,
    public readonly code:
      | "PROGRAM_INACTIVE"
      | "CONNECT_DISABLED"
      | "BELOW_MINIMUM"
      | "CONNECT_NOT_READY"
      | "IN_PROGRESS"
      | "NO_BALANCE",
  ) {
    super(message);
    this.name = "ReferralWithdrawalError";
  }
}

export interface ReferralBalanceSummary {
  availableCents: number;
  pendingCents: number;
  paidCents: number;
  minWithdrawalCents: number;
  connectReady: boolean;
}

/** Idempotency key stored on ReferralWithdrawal and passed to Stripe. */
export function referralWithdrawIdempotencyKey(withdrawalId: string): string {
  return `referral:withdraw:${withdrawalId}`;
}

export function referralTransferGroup(withdrawalId: string): string {
  return `referral_withdrawal_${withdrawalId}`;
}

function isUniqueConstraintError(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002"
  );
}

export async function markUnsentWithdrawalFailed(
  withdrawalId: string,
  failureReason: string,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.referralCommission.updateMany({
      where: { withdrawalId },
      data: { withdrawalId: null },
    });
    await tx.referralWithdrawal.update({
      where: { id: withdrawalId },
      data: {
        status: "FAILED",
        failureReason,
      },
    });
  });
}

export async function getReferralBalanceSummary(
  userId: string,
): Promise<ReferralBalanceSummary> {
  const [availableCents, pendingAgg, paidAgg, settings, account] =
    await Promise.all([
      computeAvailableBalance(userId),
      prisma.referralWithdrawal.aggregate({
        where: { userId, status: { in: ["PENDING", "PROCESSING"] } },
        _sum: { amountCents: true },
      }),
      prisma.referralWithdrawal.aggregate({
        where: { userId, status: "PAID" },
        _sum: { amountCents: true },
      }),
      getReferralProgramSettings(),
      prisma.connectedPayoutAccount.findUnique({
        where: { userId },
        select: {
          status: true,
          payoutsEnabled: true,
          transfersActive: true,
        },
      }),
    ]);

  const connectReady =
    (await getStripeConnectEnabled()) &&
    account?.status === "READY" &&
    account.payoutsEnabled === true &&
    account.transfersActive === true;

  return {
    availableCents,
    pendingCents: pendingAgg._sum.amountCents ?? 0,
    paidCents: paidAgg._sum.amountCents ?? 0,
    minWithdrawalCents: settings.minWithdrawalCents,
    connectReady,
  };
}

export async function requestReferralWithdrawal(userId: string): Promise<{
  withdrawalId: string;
  amountCents: number;
  status: "PROCESSING";
  stripeTransferId: string;
}> {
  if (!(await isReferralProgramActive())) {
    throw new ReferralWithdrawalError(
      "Referral program is not active",
      "PROGRAM_INACTIVE",
    );
  }
  if (!(await getStripeConnectEnabled())) {
    throw new ReferralWithdrawalError(
      "Stripe Connect is disabled",
      "CONNECT_DISABLED",
    );
  }

  const settings = await getReferralProgramSettings();
  const available = await computeAvailableBalance(userId);
  if (available < settings.minWithdrawalCents) {
    throw new ReferralWithdrawalError(
      `Minimum withdrawal is ${settings.minWithdrawalCents} cents`,
      "BELOW_MINIMUM",
    );
  }

  const account = await prisma.connectedPayoutAccount.findUnique({
    where: { userId },
  });
  if (
    !account ||
    account.status !== "READY" ||
    !account.payoutsEnabled ||
    !account.transfersActive
  ) {
    throw new ReferralWithdrawalError(
      "Connect payout account is not ready",
      "CONNECT_NOT_READY",
    );
  }

  const withdrawalId = randomUUID();
  const idempotencyKey = referralWithdrawIdempotencyKey(withdrawalId);

  const withdrawal = await prisma
    .$transaction(async (tx) => {
      const inFlight = await tx.referralWithdrawal.count({
        where: { userId, status: { in: ["PENDING", "PROCESSING"] } },
      });
      if (inFlight > 0) {
        throw new ReferralWithdrawalError(
          "A withdrawal is already in progress",
          "IN_PROGRESS",
        );
      }

      const row = await tx.referralWithdrawal.create({
        data: {
          id: withdrawalId,
          userId,
          amountCents: 0,
          status: "PENDING",
          idempotencyKey,
        },
      });

      await tx.referralCommission.updateMany({
        where: {
          referrerId: userId,
          status: "APPROVED",
          withdrawalId: null,
        },
        data: { withdrawalId: row.id },
      });

      const claimed = await tx.referralCommission.aggregate({
        where: {
          referrerId: userId,
          status: "APPROVED",
          withdrawalId: row.id,
        },
        _sum: { amountCents: true },
      });

      const amountCents = claimed._sum.amountCents ?? 0;
      if (amountCents < settings.minWithdrawalCents) {
        throw new ReferralWithdrawalError(
          "No withdrawable balance",
          "NO_BALANCE",
        );
      }

      return tx.referralWithdrawal.update({
        where: { id: row.id },
        data: {
          amountCents,
          status: "PROCESSING",
          failureReason: null,
        },
      });
    })
    .catch((err) => {
      if (isUniqueConstraintError(err)) {
        throw new ReferralWithdrawalError(
          "A withdrawal is already in progress",
          "IN_PROGRESS",
        );
      }
      throw err;
    });

  let transfer: Stripe.Transfer;
  try {
    transfer = await createTransfer({
      amountCents: withdrawal.amountCents,
      destinationAccountId: account.stripeAccountId,
      idempotencyKey: withdrawal.idempotencyKey,
      transferGroup: referralTransferGroup(withdrawal.id),
      metadata: {
        type: "referral_withdrawal",
        userId,
        referralWithdrawalId: withdrawal.id,
      },
    });
  } catch (err) {
    const failureReason = err instanceof Error ? err.message : String(err);
    await markUnsentWithdrawalFailed(withdrawal.id, failureReason);
    throw err;
  }

  try {
    await prisma.referralWithdrawal.updateMany({
      where: {
        id: withdrawal.id,
        status: "PROCESSING",
        stripeTransferId: null,
      },
      data: {
        stripeTransferId: transfer.id,
        failureReason: null,
      },
    });
  } catch (err) {
    console.error(
      "[referral/withdraw] transfer created but withdrawal update failed:",
      err,
    );
  }

  return {
    withdrawalId: withdrawal.id,
    amountCents: withdrawal.amountCents,
    status: "PROCESSING",
    stripeTransferId: transfer.id,
  };
}

function isReferralTransferPaid(
  transfer: Stripe.Transfer,
  eventType: string,
): boolean {
  if (eventType === "transfer.paid") return true;
  if (eventType === "transfer.failed" || eventType === "transfer.reversed") {
    return false;
  }
  if (eventType === "transfer.created") return transfer.reversed !== true;
  if (eventType === "transfer.updated") return transfer.reversed !== true;
  return false;
}

function isReferralTransferFailed(
  transfer: Stripe.Transfer,
  eventType: string,
): boolean {
  if (eventType === "transfer.failed" || eventType === "transfer.reversed") {
    return true;
  }
  if (eventType === "transfer.updated" && transfer.reversed === true) {
    return true;
  }
  return false;
}

/**
 * Stripe transfer webhook handler for referral withdrawals
 * (`metadata.type === "referral_withdrawal"`).
 */
export async function handleReferralTransferWebhook(
  transfer: Stripe.Transfer,
  eventType: string,
  connectedAccountId?: string,
): Promise<{ count: number }> {
  if (connectedAccountId) return { count: 0 };
  if (transfer.metadata?.type !== "referral_withdrawal") return { count: 0 };

  const withdrawalId = transfer.metadata.referralWithdrawalId;
  const userId = transfer.metadata.userId;
  const amountCents = transfer.amount;
  if (
    !withdrawalId ||
    !userId ||
    typeof amountCents !== "number" ||
    transfer.transfer_group !== referralTransferGroup(withdrawalId)
  ) {
    return { count: 0 };
  }

  if (isReferralTransferPaid(transfer, eventType)) {
    const result = await prisma.$transaction(async (tx) => {
      const updated = await tx.referralWithdrawal.updateMany({
        where: {
          id: withdrawalId,
          userId,
          amountCents,
          status: { in: ["PENDING", "PROCESSING"] },
          OR: [{ stripeTransferId: null }, { stripeTransferId: transfer.id }],
        },
        data: {
          status: "PAID",
          stripeTransferId: transfer.id,
          completedAt: new Date(),
          failureReason: null,
        },
      });
      if (updated.count === 1) {
        await tx.referralCommission.updateMany({
          where: { withdrawalId },
          data: { status: "PAID", paidAt: new Date() },
        });
      }
      return updated.count;
    });
    if (result === 1) {
      void sendReferralWithdrawalPaidEmail(userId, amountCents).catch((err) =>
        console.error("[referral/withdraw] withdrawal paid email failed:", err),
      );
    }
    return { count: result };
  }

  if (isReferralTransferFailed(transfer, eventType)) {
    const failureReason =
      eventType === "transfer.reversed"
        ? "Stripe transfer reversed"
        : "Stripe transfer failed";

    const result = await prisma.$transaction(async (tx) => {
      const updated = await tx.referralWithdrawal.updateMany({
        where: {
          id: withdrawalId,
          userId,
          amountCents,
          status: { in: ["PENDING", "PROCESSING", "PAID"] },
          OR: [{ stripeTransferId: null }, { stripeTransferId: transfer.id }],
        },
        data: {
          status: "FAILED",
          stripeTransferId: transfer.id,
          completedAt: null,
          failureReason,
        },
      });
      if (updated.count === 1) {
        await tx.referralCommission.updateMany({
          where: { withdrawalId },
          data: {
            status: "APPROVED",
            withdrawalId: null,
            paidAt: null,
          },
        });
      }
      return updated.count;
    });
    return { count: result };
  }

  return { count: 0 };
}
