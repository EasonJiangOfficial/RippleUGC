/**
 * Referral balance — available earnings for withdrawal.
 */
import { prisma } from "@/lib/prisma";

/**
 * Available balance = sum of APPROVED commissions minus amounts reserved
 * by PENDING or PROCESSING withdrawal batches.
 */
export async function computeAvailableBalance(
  referrerId: string,
): Promise<number> {
  const [approvedAgg, reservedAgg] = await Promise.all([
    prisma.referralCommission.aggregate({
      where: { referrerId, status: "APPROVED" },
      _sum: { amountCents: true },
    }),
    prisma.referralWithdrawal.aggregate({
      where: {
        userId: referrerId,
        status: { in: ["PENDING", "PROCESSING"] },
      },
      _sum: { amountCents: true },
    }),
  ]);

  const approved = approvedAgg._sum.amountCents ?? 0;
  const reserved = reservedAgg._sum.amountCents ?? 0;
  return Math.max(0, approved - reserved);
}
