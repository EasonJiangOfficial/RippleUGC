/**
 * Referral conversion eligibility helpers.
 */
import { prisma } from "@/lib/prisma";

/**
 * True when the referred user has a SIGNED_UP attribution that has not yet
 * converted — i.e. this invoice.paid is eligible to trigger conversion.
 */
export async function isFirstPaidInvoiceForUser(
  userId: string,
): Promise<boolean> {
  const attribution = await prisma.referralAttribution.findUnique({
    where: { referredUserId: userId },
    select: { status: true, isSelfReferral: true },
  });
  return (
    attribution != null &&
    attribution.status === "SIGNED_UP" &&
    !attribution.isSelfReferral
  );
}
