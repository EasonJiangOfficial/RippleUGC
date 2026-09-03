/**
 * Referral conversion eligibility helpers.
 */
import { prisma } from "@/lib/prisma";

/**
 * True when the referred user has a SIGNED_UP attribution that has not yet
 * converted — i.e. this invoice.paid is eligible to trigger conversion.
 *
 * ⚠️ THIS IS ONLY HALF THE RULE, AND IT IS THE HALF THAT IGNORES TRIALS.
 * The caller (`app/api/stripe/webhook/route.ts`, the `invoice.paid` case) only
 * asks this question when `invoice.amount_paid > 0`. That is deliberate and it
 * is what makes the 7-day MAX trial safe: a trial's invoice is $0, so it never
 * reaches here, the attribution stays SIGNED_UP for the whole trial, and the
 * conversion lands on the FIRST invoice that actually took money.
 *
 * So: a referee on trial is NOT converted at signup and NOT converted during
 * the trial — they convert at the first real charge. Nothing expires while
 * they wait (the attribution window governs the CLICK→signup gap, not
 * signup→payment), so a long trial cannot lose the referrer their reward.
 *
 * Pinned by app/api/stripe/__tests__/webhook-referral-conversion.test.ts, and
 * the `/referrals` page copy is written to say the same thing.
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
